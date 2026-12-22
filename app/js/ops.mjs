/* PDF 写操作：全部经 pdf-lib 落到真实文件 */
const L = window.PDFLib;
const { PDFDocument, degrees, rgb, PDFName, PDFHexString, PDFString, PDFArray, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList } = L;

const AUTHOR = 'MiniPDF';

function dateStr(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}+08'00'`;
}

function colorArr(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const v = m ? parseInt(m[1], 16) : 0xffe14d;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

async function loadDoc(bytes) {
  return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
}

function annotDict(pdfDoc, page, a) {
  const ctx = pdfDoc.context;
  const rect = a.rects[0];
  const common = {
    Type: 'Annot',
    Rect: [rect[0], rect[1], rect[2], rect[3]],
    F: 4,
    T: PDFHexString.fromText(a.author || AUTHOR),
    M: PDFString.of(dateStr(new Date(a.ts || Date.now()))),
    P: page.ref,
    NM: PDFString.of(a.id || 'minipdf'),
  };
  const contents = { Contents: PDFHexString.fromText(a.content || '') };
  let dict = null;
  if (a.type === 'highlight' || a.type === 'underline' || a.type === 'strikeout') {
    const sub = a.type === 'highlight' ? 'Highlight' : a.type === 'underline' ? 'Underline' : 'StrikeOut';
    const quads = [];
    for (const q of a.rects) quads.push(q[0], q[3], q[2], q[3], q[0], q[1], q[2], q[1]);
    dict = ctx.obj({ ...common, Subtype: sub, C: colorArr(a.color), CA: 0.42, QuadPoints: quads, ...contents });
  } else if (a.type === 'note') {
    dict = ctx.obj({ ...common, Subtype: 'Text', Name: 'Comment', C: colorArr(a.color), Open: false, ...contents });
  } else if (a.type === 'rect' || a.type === 'circle') {
    dict = ctx.obj({ ...common, Subtype: a.type === 'circle' ? 'Circle' : 'Square', C: colorArr(a.color), BS: { W: a.strokeWidth || 2, S: 'S' }, ...contents });
  } else if (a.type === 'ink') {
    dict = ctx.obj({
      ...common, Subtype: 'Ink', C: colorArr(a.color),
      BS: { W: a.strokeWidth || 2, S: 'S' },
      InkList: [a.points.flatMap((p) => [p[0], p[1]])],
      ...contents,
    });
  } else if (a.type === 'arrow' || a.type === 'measure' || a.type === 'line') {
    const isMeasure = a.type === 'measure';
    const isLine = a.type === 'line';
    dict = ctx.obj({
      ...common, Subtype: 'Line', C: colorArr(a.color),
      L: [a.points[0][0], a.points[0][1], a.points[1][0], a.points[1][1]],
      LE: [PDFName.of(isMeasure ? 'Butt' : 'None'), PDFName.of(isMeasure ? 'Butt' : isLine ? 'None' : 'OpenArrow')],
      BS: { W: a.strokeWidth || (isMeasure ? 1.5 : 2), S: 'S' },
      ...contents,
    });
  }
  return dict;
}

function applyAnnots(pdfDoc, annots) {
  const ctx = pdfDoc.context;
  const pages = pdfDoc.getPages();
  const byPage = new Map();
  for (const a of annots) {
    const page = pages[a.page - 1];
    if (!page) continue;
    const dict = annotDict(pdfDoc, page, a);
    if (!dict) continue;
    const ref = ctx.register(dict);
    if (!byPage.has(a.page - 1)) byPage.set(a.page - 1, []);
    byPage.get(a.page - 1).push(ref);
  }
  for (const [pi, refs] of byPage) {
    const page = pages[pi];
    let arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) {
      arr = PDFArray.withContext(ctx);
      page.node.set(PDFName.of('Annots'), arr);
    }
    for (const r of refs) arr.push(r);
  }
}

/** 删除 MiniPDF 自己写入的注释（按 /NM 匹配） */
function removeAnnots(pdfDoc, removed) {
  if (!removed || !removed.length) return;
  const ctx = pdfDoc.context;
  const pages = pdfDoc.getPages();
  for (const item of removed) {
    const page = pages[item.page - 1];
    if (!page) continue;
    const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) continue;
    const keep = PDFArray.withContext(ctx);
    for (let i = 0; i < arr.size(); i++) {
      const ref = arr.get(i);
      const dict = ctx.lookup(ref);
      const nmObj = dict && dict.get ? dict.get(PDFName.of('NM')) : null;
      let nm = '';
      try { nm = nmObj && nmObj.decodeText ? nmObj.decodeText() : String(nmObj || ''); } catch { nm = ''; }
      if (nm && nm === item.nm) continue;
      keep.push(ref);
    }
    page.node.set(PDFName.of('Annots'), keep);
  }
}

/** 把 canvas 里的文字/图片按 PDF 坐标贴到页面上（真正写进内容流） */
async function drawRaster(pdfDoc, page, dataUrl, rect, opts = {}) {
  let bytes = dataUrlBytes(dataUrl);
  const isJpg = /^data:image\/jpe?g/.test(dataUrl);
  const img = isJpg ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
  const width = rect[2] - rect[0];
  const height = rect[3] - rect[1];
  page.drawImage(img, { x: rect[0], y: rect[1], width, height, opacity: opts.opacity ?? 1 });
}

function dataUrlBytes(url) {
  const b64 = String(url).split(',')[1] || '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ────────────────────────────────────────────────────────────
   文字排版内核
   预览和写入共用这一套，保证「看到的」就是「存进去的」
   ──────────────────────────────────────────────────────────── */
export const TEXT_STYLE_DEFAULT = Object.freeze({
  font: 'Microsoft YaHei',
  fontSize: 12,
  color: '#111111',
  bold: false,
  italic: false,
  underline: false,
  script: 'none',      // none | sup | sub
  align: 'left',       // left | center | right | justify
  lineSpacing: 1.32,
  paraSpacing: 0,
  charSpacing: 0,
  hScale: 100,         // 水平缩放 %
  list: 'none',        // none | bullet | number
  opacity: 1,
  rotate: 0,
  flipH: false,
  flipV: false,
});

/* Acrobat「编辑 PDF → 格式」里的字体下拉，对应本机可用的同名字体 */
export const FONT_CHOICES = [
  ['Microsoft YaHei', '微软雅黑'],
  ['SimSun', '宋体'],
  ['SimHei', '黑体'],
  ['KaiTi', '楷体'],
  ['FangSong', '仿宋'],
  ['DengXian', '等线'],
  ['Arial', 'Arial'],
  ['Times New Roman', 'Times New Roman'],
  ['Calibri', 'Calibri'],
  ['Georgia', 'Georgia'],
  ['Courier New', 'Courier New'],
];

let _measure = null;
function measureCtx() {
  if (!_measure) {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    _measure = c.getContext('2d');
  }
  return _measure;
}

function familyOf(a) {
  return `"${a.font || 'Microsoft YaHei'}", "Microsoft YaHei", "Segoe UI", sans-serif`;
}

function fontCss(a, size) {
  const weight = a.bold ? '700' : '400';
  const style = a.italic ? 'italic' : 'normal';
  return `${style} ${weight} ${size}px ${familyOf(a)}`;
}

function nominalSize(a) { return Math.max(1, Number(a.fontSize) || 12); }
function scriptScale(a) { return a.script === 'sup' || a.script === 'sub' ? 0.62 : 1; }
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

/**
 * 排版：折行、每行宽度、行高、段间距。
 * 单位统一用 PDF 点（1pt = 1px 的画布坐标）。
 */
export function textBoxLines(a, widthPt) {
  const fs = nominalSize(a);
  const size = fs * scriptScale(a);
  const hs = Math.max(10, num(a.hScale, 100)) / 100;
  const cs = num(a.charSpacing, 0);
  const pad = 2;
  const maxW = Math.max(8, widthPt - pad * 2);
  const ctx = measureCtx();
  ctx.font = fontCss(a, size);
  const charW = (ch) => ctx.measureText(ch).width * hs + cs;

  const paras = String(a.content == null ? '' : a.content).split('\n');
  const lines = [];
  paras.forEach((para, pi) => {
    let text = para;
    if (a.list === 'bullet') text = '• ' + para;
    else if (a.list === 'number') text = (pi + 1) + '. ' + para;
    if (!text) { lines.push({ text: '', w: 0, para: pi, last: true }); return; }
    let cur = '';
    let curW = 0;
    for (const ch of text) {
      const cw = charW(ch);
      if (cur && curW + cw > maxW) {
        lines.push({ text: cur, w: curW, para: pi, last: false });
        cur = ch; curW = cw;
      } else { cur += ch; curW += cw; }
    }
    if (cur) lines.push({ text: cur, w: curW, para: pi, last: true });
  });
  return {
    lines, fs, size, pad, maxW, hs, cs,
    lineH: fs * Math.max(0.5, num(a.lineSpacing, 1.32)),
    paraSpacing: Math.max(0, num(a.paraSpacing, 0)),
  };
}

/** 文本块自然高度（pt）：段落数决定段间距，行数决定行高 */
export function textBoxHeight(a, widthPt) {
  const lay = textBoxLines(a, widthPt);
  const paras = new Set(lay.lines.map((l) => l.para)).size;
  return lay.pad * 2 + lay.lines.length * lay.lineH + Math.max(0, paras - 1) * lay.paraSpacing;
}

function drawLines(ctx, a, lay, widthPt) {
  const { lines, fs, size, pad, maxW, lineH, paraSpacing } = lay;
  ctx.font = fontCss(a, size);
  ctx.fillStyle = a.color || '#111111';
  ctx.globalAlpha = Math.max(0, Math.min(1, num(a.opacity, 1)));
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const lift = a.script === 'sup' ? -fs * 0.36 : a.script === 'sub' ? fs * 0.18 : 0;
  let y = pad;
  let prev = lines.length ? lines[0].para : 0;
  for (const ln of lines) {
    if (ln.para !== prev) { y += paraSpacing; prev = ln.para; }
    const baseline = y + fs * 0.8 + lift;
    let extra = 0;
    if (a.align === 'justify' && !ln.last && ln.text.length > 1) {
      extra = Math.max(0, (maxW - ln.w) / (ln.text.length - 1));
    }
    const lineW = ln.w + extra * Math.max(0, ln.text.length - 1);
    let x = pad;
    if (a.align === 'center') x = pad + (maxW - lineW) / 2;
    else if (a.align === 'right') x = pad + (maxW - lineW);
    const startX = x;
    for (const ch of ln.text) {
      const cw = ctx.measureText(ch).width;
      if (ch !== ' ') {
        if (Math.abs(lay.hs - 1) > 1e-3) {
          ctx.save();
          ctx.translate(x, baseline);
          ctx.scale(lay.hs, 1);
          ctx.fillText(ch, 0, 0);
          ctx.restore();
        } else {
          ctx.fillText(ch, x, baseline);
        }
      }
      x += cw * lay.hs + lay.cs + extra;
    }
    if (a.underline && ln.text.trim()) {
      ctx.fillRect(startX, baseline + fs * 0.16, Math.max(1, lineW), Math.max(0.6, fs * 0.055));
    }
    y += lineH;
  }
  ctx.globalAlpha = 1;
}

/**
 * 文本块 → canvas。预览和保存都走这里。
 * rotate / flipH / flipV 作用在整块字上，边框不变。
 */
export function renderTextBox(a, widthPt, heightPt, scale = 3) {
  const W = Math.max(8, widthPt);
  const H = Math.max(8, heightPt);
  const rot = ((Math.round(num(a.rotate, 0)) % 360) + 360) % 360;
  // 转 90/270 时按「换过来」的尺寸排版，转回去正好铺满整框，字不会被压扁
  const swap = rot === 90 || rot === 270;
  const layW = swap ? H : W;
  const layH = swap ? W : H;

  const src = document.createElement('canvas');
  src.width = Math.max(1, Math.round(layW * scale));
  src.height = Math.max(1, Math.round(layH * scale));
  const ctx = src.getContext('2d');
  ctx.scale(scale, scale);
  drawLines(ctx, a, textBoxLines(a, layW), layW);

  if (!rot && !a.flipH && !a.flipV) {
    src._scale = scale;
    return src;
  }

  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(W * scale));
  out.height = Math.max(1, Math.round(H * scale));
  const octx = out.getContext('2d');
  octx.save();
  octx.translate(out.width / 2, out.height / 2);
  if (rot) octx.rotate((rot * Math.PI) / 180);
  octx.scale(a.flipH ? -1 : 1, a.flipV ? -1 : 1);
  octx.drawImage(src, -src.width / 2, -src.height / 2);
  octx.restore();
  return out;
}

/** 文本框 → 位图（避免 CJK 字体嵌入问题，保证所见即所得） */
export function textboxToPng(a, scale = 3) {
  const rect = a.rects[0];
  const w = Math.max(24, rect[2] - rect[0]);
  const hh = Math.max(14, rect[3] - rect[1]);
  return renderTextBox(a, w, hh, scale).toDataURL('image/png');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** 图片/签名的翻转、旋转：先转成位图再嵌入，不依赖 pdf-lib 的变换原点 */
export async function transformRaster(dataUrl, opts = {}) {
  const rot = ((Math.round(num(opts.rotate, 0)) % 360) + 360) % 360;
  if (!rot && !opts.flipH && !opts.flipV) return dataUrl;
  const img = await loadImage(dataUrl);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const swap = rot === 90 || rot === 270;
  const c = document.createElement('canvas');
  c.width = swap ? ih : iw;
  c.height = swap ? iw : ih;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(opts.flipH ? -1 : 1, opts.flipV ? -1 : 1);
  ctx.drawImage(img, -iw / 2, -ih / 2);
  return c.toDataURL('image/png');
}

/**
 * 裁剪位图：按四边裁掉的百分比（0~0.9）切一块出来。
 * 返回新的 dataURL 和宽高比，调用方按新比例改矩形，避免拉扁。
 */
export async function cropRaster(dataUrl, frac = {}) {
  const img = await loadImage(dataUrl);
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  const f = (v) => Math.min(0.9, Math.max(0, num(v, 0)));
  const l = f(frac.l), r = f(frac.r), t = f(frac.t), b = f(frac.b);
  const sx = Math.round(W * l);
  const sy = Math.round(H * t);
  const sw = Math.max(1, Math.round(W * (1 - Math.min(0.98, l + r))));
  const sh = Math.max(1, Math.round(H * (1 - Math.min(0.98, t + b))));
  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return { dataUrl: c.toDataURL('image/png'), ratio: sw / sh, w: sw, h: sh };
}

/**
 * 生成待保存的字节。
 * @param {Uint8Array} bytes 原始文件
 * @param {Array} annots 应用层注释
 * @param {Object} fields 表单字段值
 */
export async function savePdf(bytes, annots = [], fields = {}, opts = {}) {
  const pdfDoc = await loadDoc(bytes);
  const pages = pdfDoc.getPages();

  removeAnnots(pdfDoc, opts.removed);

  const vectorAnnots = [];
  for (const a of annots) {
    if (!pages[a.page - 1]) continue;
    if (BAKED_TYPES.has(a.type)) {
      let dataUrl = null;
      if (a.type === 'textbox') dataUrl = textboxToPng(a, 3);
      else if (a.type === 'stamp') dataUrl = stampToPng(a.content || '已批准', a.color || '#d7373f', a.subtext || '');
      else if (MARK_TYPES.has(a.type)) dataUrl = markToPng(a.type, a.color || '#111111');
      else dataUrl = await transformRaster(a.dataUrl, a);
      if (dataUrl) {
        // 文本框默认先在底下铺一层白，盖住被替换的原文；否则新旧文字叠在一起没法看
        if (a.type === 'textbox' && a.erase !== false) {
          const r = a.rects[0];
          pages[a.page - 1].drawRectangle({
            x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1],
            color: rgb(1, 1, 1), opacity: num(a.opacity, 1) < 1 ? num(a.opacity, 1) : 1,
          });
        }
        await drawRaster(pdfDoc, pages[a.page - 1], dataUrl, a.rects[0]);
      }
      continue;
    }
    vectorAnnots.push(a);
  }
  applyAnnots(pdfDoc, vectorAnnots);

  if (fields && Object.keys(fields).length) {
    const form = pdfDoc.getForm();
    for (const [name, val] of Object.entries(fields)) {
      try {
        const f = form.getField(name);
        if (!f) continue;
        if (f instanceof PDFTextField) f.setText(val == null ? '' : String(val));
        else if (f instanceof PDFCheckBox) (val ? f.check() : f.uncheck());
        else if (f instanceof PDFRadioGroup) { if (val) f.select(String(val)); }
        else if (f instanceof PDFDropdown) { if (val) f.select(String(val)); }
        else if (f instanceof PDFOptionList) { if (val) f.select(String(val)); }
        else console.warn('unsupported field type', name);
      } catch { /* 字段类型不支持时跳过，不让整份保存失败 */ }
    }
    try { form.updateFieldAppearances(); } catch { /* 某些字体缺失时忽略 */ }
  }

  if (opts.title) pdfDoc.setTitle(opts.title, { showInWindowTitleBar: false });
  pdfDoc.setModificationDate(new Date());
  return pdfDoc.save({ useObjectStreams: true });
}

export async function rotatePages(bytes, indices, delta) {
  const pdfDoc = await loadDoc(bytes);
  const pages = pdfDoc.getPages();
  for (const i of indices) {
    const page = pages[i];
    if (!page) continue;
    const cur = page.getRotation().angle || 0;
    page.setRotation(degrees(((cur + delta) % 360 + 360) % 360));
  }
  return pdfDoc.save();
}

export async function deletePages(bytes, indices) {
  const pdfDoc = await loadDoc(bytes);
  [...indices].sort((a, b) => b - a).forEach((i) => {
    if (i >= 0 && i < pdfDoc.getPageCount()) pdfDoc.removePage(i);
  });
  if (pdfDoc.getPageCount() === 0) throw new Error('不能删除全部页面');
  return pdfDoc.save();
}

export async function movePage(bytes, from, to) {
  const src = await loadDoc(bytes);
  const n = src.getPageCount();
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return null;
  const order = [...Array(n).keys()];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, order);
  copied.forEach((p) => out.addPage(p));
  copyMeta(src, out);
  return out.save();
}

function copyMeta(src, out) {
  try {
    const t = src.getTitle();
    if (t) out.setTitle(t);
    const a = src.getAuthor();
    if (a) out.setAuthor(a);
    const s = src.getSubject();
    if (s) out.setSubject(s);
  } catch { /* 元数据缺失不影响 */ }
}

export async function insertPages(bytes, otherBytes, indices, at) {
  const base = await loadDoc(bytes);
  const other = await loadDoc(otherBytes);
  const total = other.getPageCount();
  const picks = indices && indices.length ? indices : [...Array(total).keys()];
  const copied = await base.copyPages(other, picks.filter((i) => i >= 0 && i < total));
  const pos = Math.max(0, Math.min(at, base.getPageCount()));
  copied.forEach((p, k) => base.insertPage(pos + k, p));
  return base.save();
}

export async function extractPages(bytes, indices) {
  const src = await loadDoc(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  copyMeta(src, out);
  return out.save();
}

export async function splitEvery(bytes, chunk) {
  const src = await loadDoc(bytes);
  const n = src.getPageCount();
  const results = [];
  for (let start = 0; start < n; start += chunk) {
    const idx = [];
    for (let i = start; i < Math.min(n, start + chunk); i++) idx.push(i);
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, idx);
    copied.forEach((p) => out.addPage(p));
    copyMeta(src, out);
    results.push({ from: start + 1, to: idx[idx.length - 1] + 1, bytes: await out.save() });
  }
  return results;
}

/** 逐页栅格化重建：压缩 / 真修订 / 统一格式 */
export async function rasterize(bytes, renderFn, opts = {}) {
  const { dpi = 120, quality = 0.72, affected = null, redacts = [] } = opts;
  const src = await loadDoc(bytes);
  const n = src.getPageCount();
  const out = await PDFDocument.create();
  const scale = dpi / 72;
  for (let i = 0; i < n; i++) {
    const hit = !affected || affected.has(i);
    if (!hit) {
      const [p] = await out.copyPages(src, [i]);
      out.addPage(p);
      continue;
    }
    const canvas = await renderFn(i + 1, scale);
    const boxes = redacts.filter((r) => r.page === i + 1);
    const ctx = canvas.getContext('2d');
    if (boxes.length) {
      ctx.fillStyle = '#000';
      const vp = canvas._viewport;
      for (const b of boxes) {
        const rect = b.rect;
        if (vp) {
          const rr = vp.convertToViewportRectangle(rect);
          const x = Math.min(rr[0], rr[2]);
          const y = Math.min(rr[1], rr[3]);
          ctx.fillRect(x, y, Math.abs(rr[2] - rr[0]), Math.abs(rr[3] - rr[1]));
        } else {
          const x = rect[0] * scale;
          const y = canvas.height - rect[3] * scale;
          ctx.fillRect(x, y, (rect[2] - rect[0]) * scale, (rect[3] - rect[1]) * scale);
        }
      }
    }
    const jpg = canvas.toDataURL('image/jpeg', quality);
    const img = await out.embedJpg(dataUrlBytes(jpg));
    const page = out.addPage([canvas.width / scale, canvas.height / scale]);
    page.drawImage(img, { x: 0, y: 0, width: canvas.width / scale, height: canvas.height / scale });
  }
  copyMeta(src, out);
  return out.save({ useObjectStreams: true });
}

/** 按顺序重建：把栅格页插回原位置（压缩时用不到，保留接口） */
export async function rebuildWithOrder(bytes, pageBuilders) {
  const out = await PDFDocument.create();
  for (const b of pageBuilders) {
    if (b.copy) {
      const [p] = await out.copyPages(b.from, [b.index]);
      out.addPage(p);
    } else if (b.image) {
      const page = out.addPage(b.size);
      page.drawImage(b.image, { x: 0, y: 0, width: b.size[0], height: b.size[1] });
    }
  }
  return out.save();
}

export async function setMetadata(bytes, patch) {
  const pdfDoc = await loadDoc(bytes);
  if (patch.title != null) pdfDoc.setTitle(patch.title);
  if (patch.author != null) pdfDoc.setAuthor(patch.author);
  if (patch.subject != null) pdfDoc.setSubject(patch.subject);
  if (patch.keywords != null) pdfDoc.setKeywords(String(patch.keywords).split(/[,，;；]/).map((s) => s.trim()).filter(Boolean));
  if (patch.creator != null) pdfDoc.setCreator(patch.creator);
  pdfDoc.setProducer('MiniPDF');
  pdfDoc.setModificationDate(new Date());
  return pdfDoc.save();
}

export async function pageSizes(bytes) {
  const pdfDoc = await loadDoc(bytes);
  return pdfDoc.getPages().map((p) => {
    const { width, height } = p.getSize();
    return { width, height, rotation: p.getRotation().angle || 0 };
  });
}

/** 渲染印章为高分辨率透明 PNG（对齐 Acrobat stamp.aapp1 AddStamp） */
export function stampToPng(label = '已批准', color = '#d7373f', subtext = '') {
  const scale = 3;
  const w = 156, h = subtext ? 54 : 42;
  const c = document.createElement('canvas');
  c.width = w * scale;
  c.height = h * scale;
  const ctx = c.getContext('2d');
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(3, 3, w - 6, h - 6, 7);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(7, 7, w - 14, h - 14, 4);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 18px "Microsoft YaHei", "SimHei", sans-serif';
  ctx.fillText(label, w / 2, subtext ? h / 2 - 7 : h / 2 + 1);
  if (subtext) {
    ctx.font = '400 10px "Microsoft YaHei", sans-serif';
    ctx.fillText(subtext, w / 2, h / 2 + 13);
  }
  return c.toDataURL('image/png');
}

/** 添加文字水印（对齐 Acrobat edit.aapp1 Watermark） */
export async function addWatermark(bytes, opts = {}) {
  const { text = '内部资料', fontSize = 44, angle = -35, opacity = 0.22, color = '#d7373f', pages = null } = opts;
  const pdfDoc = await loadDoc(bytes);
  const all = pdfDoc.getPages();
  const c = document.createElement('canvas');
  const scale = 2;
  const box = Math.max(240, Math.min(720, text.length * fontSize * 1.4 + 120));
  c.width = box * scale;
  c.height = box * scale;
  const ctx = c.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(box / 2, box / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.fillStyle = color;
  ctx.globalAlpha = Math.max(0.05, Math.min(1, opacity));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${fontSize}px "Microsoft YaHei", "SimHei", sans-serif`;
  ctx.fillText(text, 0, 0);
  const img = await pdfDoc.embedPng(dataUrlBytes(c.toDataURL('image/png')));
  all.forEach((p, i) => {
    if (pages && !pages.has(i)) return;
    const { width, height } = p.getSize();
    const s = Math.min(width * 0.85, height * 0.85, box);
    p.drawImage(img, { x: (width - s) / 2, y: (height - s) / 2, width: s, height: s });
  });
  return pdfDoc.save({ useObjectStreams: true });
}

/** 添加页眉和页脚（对齐 Acrobat edit.aapp1 HeaderFooter） */
export async function addHeaderFooter(bytes, opts = {}) {
  const { header = '', footer = '第 {page} 页 / 共 {total} 页', fontSize = 10, color = '#444444', margin = 24 } = opts;
  const pdfDoc = await loadDoc(bytes);
  const all = pdfDoc.getPages();
  const total = all.length;
  const expand = (tpl, n) => String(tpl || '').replace(/\{page\}/g, String(n)).replace(/\{total\}/g, String(total));
  const renderLine = async (txt, wPt) => {
    const scale = 2;
    const hPt = Math.max(18, fontSize * 1.8);
    const c = document.createElement('canvas');
    c.width = Math.round(wPt * scale);
    c.height = Math.round(hPt * scale);
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = color;
    ctx.font = `400 ${fontSize}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, wPt / 2, hPt / 2);
    return { img: await pdfDoc.embedPng(dataUrlBytes(c.toDataURL('image/png'))), hPt };
  };
  for (let i = 0; i < total; i++) {
    const p = all[i];
    const { width, height } = p.getSize();
    const ht = expand(header, i + 1).trim();
    const ft = expand(footer, i + 1).trim();
    if (ht) {
      const { img, hPt } = await renderLine(ht, width - margin * 2);
      p.drawImage(img, { x: margin, y: height - margin - hPt, width: width - margin * 2, height: hPt });
    }
    if (ft) {
      const { img, hPt } = await renderLine(ft, width - margin * 2);
      p.drawImage(img, { x: margin, y: margin, width: width - margin * 2, height: hPt });
    }
  }
  return pdfDoc.save({ useObjectStreams: true });
}

/** 裁剪页面 CropBox（对齐 Acrobat pages.aapp1 CropPages） */
export async function cropPdfPages(bytes, indices, margins = {}) {
  const pdfDoc = await loadDoc(bytes);
  const all = pdfDoc.getPages();
  const l = Math.max(0, Number(margins.l) || 0);
  const r = Math.max(0, Number(margins.r) || 0);
  const t = Math.max(0, Number(margins.t) || 0);
  const b = Math.max(0, Number(margins.b) || 0);
  for (const i of indices) {
    const p = all[i];
    if (!p) continue;
    const { width, height } = p.getSize();
    const nw = Math.max(36, width - l - r);
    const nh = Math.max(36, height - t - b);
    p.setCropBox(l, b, nw, nh);
  }
  return pdfDoc.save();
}

export const MARK_TYPES = new Set(['checkmark', 'cross', 'circlemark', 'linemark', 'dotmark']);
export const BAKED_TYPES = new Set(['textbox', 'image', 'sign', 'stamp', ...MARK_TYPES]);

/** 渲染填写和签名快捷符号（对齐 Acrobat fillsign.aapp1） */
export function markToPng(type, color = '#111111') {
  const s = 96;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (type === 'checkmark') {
    ctx.beginPath(); ctx.moveTo(18, 52); ctx.lineTo(40, 74); ctx.lineTo(78, 26); ctx.stroke();
  } else if (type === 'cross') {
    ctx.beginPath(); ctx.moveTo(22, 22); ctx.lineTo(74, 74); ctx.moveTo(74, 22); ctx.lineTo(22, 74); ctx.stroke();
  } else if (type === 'circlemark') {
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.arc(48, 48, 34, 0, Math.PI * 2); ctx.stroke();
  } else if (type === 'linemark') {
    ctx.beginPath(); ctx.moveTo(12, 48); ctx.lineTo(84, 48); ctx.stroke();
  } else if (type === 'dotmark') {
    ctx.beginPath(); ctx.arc(48, 48, 20, 0, Math.PI * 2); ctx.fill();
  }
  return c.toDataURL('image/png');
}

/** 读取每页 /Annots 的 /NM、/T、/Subtype、/Rect，用于重开后识别 MiniPDF 自写注释 */
export async function readAnnotNames(bytes) {
  const pdfDoc = await loadDoc(bytes);
  const ctx = pdfDoc.context;
  const pages = pdfDoc.getPages();
  const out = {};
  pages.forEach((p, idx) => {
    const arr = p.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) return;
    const list = [];
    for (let i = 0; i < arr.size(); i++) {
      const dict = ctx.lookup(arr.get(i));
      if (!dict || !dict.get) continue;
      const decode = (key) => {
        const obj = dict.get(PDFName.of(key));
        if (!obj) return '';
        try { return obj.decodeText ? obj.decodeText() : (obj.asString ? obj.asString() : String(obj)); } catch { return ''; }
      };
      const nm = decode('NM');
      const t = decode('T');
      const subObj = dict.get(PDFName.of('Subtype'));
      const subtype = subObj ? String(subObj).replace(/^\//, '') : '';
      const rectArr = dict.lookupMaybe ? dict.lookupMaybe(PDFName.of('Rect'), PDFArray) : null;
      const rect = rectArr && rectArr.size() === 4
        ? [rectArr.get(0).asNumber(), rectArr.get(1).asNumber(), rectArr.get(2).asNumber(), rectArr.get(3).asNumber()]
        : null;
      list.push({ nm, t, subtype, rect });
    }
    if (list.length) out[idx + 1] = list;
  });
  return out;
}

/** 替换指定页（对齐 Acrobat pages.aapp1 ReplacePages） */
export async function replacePage(bytes, targetIdx, otherBytes, sourceIdx = 0) {
  const base = await loadDoc(bytes);
  const other = await loadDoc(otherBytes);
  if (targetIdx < 0 || targetIdx >= base.getPageCount()) throw new Error('目标页超出范围');
  const si = Math.max(0, Math.min(sourceIdx, other.getPageCount() - 1));
  const [copied] = await base.copyPages(other, [si]);
  base.removePage(targetIdx);
  base.insertPage(targetIdx, copied);
  return base.save();
}

/** 在指定位置插入空白页 */
export async function insertBlankPage(bytes, at, size = null) {
  const pdfDoc = await loadDoc(bytes);
  const n = pdfDoc.getPageCount();
  let w = 595.28, h = 841.89;
  if (size && size.w && size.h) { w = size.w; h = size.h; }
  else if (n > 0) {
    const ref = pdfDoc.getPages()[Math.max(0, Math.min(at - 1, n - 1))];
    const sz = ref.getSize();
    w = sz.width; h = sz.height;
  }
  const pos = Math.max(0, Math.min(at, n));
  pdfDoc.insertPage(pos, [w, h]);
  return pdfDoc.save();
}

/** 添加底层文档背景色（前置插入 /Contents 数组，不遮盖正文） */
export async function addBackground(bytes, opts = {}) {
  const { color = '#fff7e6', opacity = 0.35, pages = null } = opts;
  const pdfDoc = await loadDoc(bytes);
  const ctx = pdfDoc.context;
  const [cr, cg, cb] = colorArr(color);
  const op = Math.max(0, Math.min(1, Number(opacity) || 0.35));
  // 与白色混合，避免依赖额外 ExtGState 字典
  const r = cr * op + (1 - op);
  const g = cg * op + (1 - op);
  const b = cb * op + (1 - op);
  const all = pdfDoc.getPages();
  all.forEach((p, i) => {
    if (pages && !pages.has(i)) return;
    const { width, height } = p.getSize();
    const bgStream = ctx.stream(`q ${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)} rg 0 0 ${width.toFixed(2)} ${height.toFixed(2)} re f Q\n`);
    const bgRef = ctx.register(bgStream);
    const rawContents = p.node.get(PDFName.of('Contents'));
    const arr = PDFArray.withContext(ctx);
    arr.push(bgRef);
    if (rawContents) {
      const looked = ctx.lookup(rawContents);
      if (looked instanceof PDFArray) {
        for (let j = 0; j < looked.size(); j++) arr.push(looked.get(j));
      } else {
        arr.push(rawContents);
      }
    }
    p.node.set(PDFName.of('Contents'), arr);
  });
  return pdfDoc.save({ useObjectStreams: true });
}

/** 添加贝茨编号（对齐 Acrobat pages.aapp1 BatesNumbering） */
export async function addBatesNumbering(bytes, opts = {}) {
  const { prefix = 'DOC-', start = 1, digits = 6, suffix = '', position = 'bottom-right', fontSize = 9, color = '#222222', margin = 20 } = opts;
  const pdfDoc = await loadDoc(bytes);
  const all = pdfDoc.getPages();
  const sNum = Math.max(0, Math.floor(Number(start) || 1));
  const dLen = Math.max(1, Math.min(12, Math.floor(Number(digits) || 6)));
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    const { width, height } = p.getSize();
    const label = `${prefix}${String(sNum + i).padStart(dLen, '0')}${suffix}`;
    const scale = 3;
    const wPt = Math.max(80, label.length * fontSize * 0.8 + 16);
    const hPt = Math.max(16, fontSize * 1.8);
    const c = document.createElement('canvas');
    c.width = Math.round(wPt * scale);
    c.height = Math.round(hPt * scale);
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = color;
    ctx.font = `600 ${fontSize}px "Cascadia Mono", Consolas, "Microsoft YaHei", monospace`;
    ctx.textBaseline = 'middle';
    const isRight = position.endsWith('right');
    const isCenter = position.endsWith('center');
    const isTop = position.startsWith('top');
    ctx.textAlign = isRight ? 'right' : isCenter ? 'center' : 'left';
    ctx.fillText(label, isRight ? wPt - 4 : isCenter ? wPt / 2 : 4, hPt / 2);
    const img = await pdfDoc.embedPng(dataUrlBytes(c.toDataURL('image/png')));
    const x = isRight ? width - margin - wPt : isCenter ? (width - wPt) / 2 : margin;
    const y = isTop ? height - margin - hPt : margin;
    p.drawImage(img, { x, y, width: wPt, height: hPt });
  }
  return pdfDoc.save({ useObjectStreams: true });
}

/** 新增 AcroForm 表单字段（对齐 Acrobat forms.aapp24） */
export async function addFormFields(bytes, newFields = []) {
  if (!newFields || !newFields.length) return bytes;
  const pdfDoc = await loadDoc(bytes);
  const form = pdfDoc.getForm();
  const pages = pdfDoc.getPages();
  for (const nf of newFields) {
    const page = pages[(nf.page || 1) - 1];
    if (!page || !nf.rect) continue;
    const [x1, y1, x2, y2] = nf.rect;
    const w = Math.max(12, x2 - x1);
    const h = Math.max(12, y2 - y1);
    const baseName = (nf.name || `field_${Date.now()}`).trim();
    let name = baseName;
    let seq = 1;
    const existing = new Set(form.getFields().map((f) => f.getName()));
    while (existing.has(name)) { name = `${baseName}_${seq++}`; }
    if (nf.fieldType === 'check') {
      const cb = form.createCheckBox(name);
      cb.addToPage(page, { x: x1, y: y1, width: Math.min(w, h, 24), height: Math.min(w, h, 24) });
      if (nf.defaultValue) cb.check();
    } else if (nf.fieldType === 'dropdown') {
      const dd = form.createDropdown(name);
      const opts = (nf.options || '选项 1\n选项 2').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      dd.addOptions(opts.length ? opts : ['选项 1']);
      dd.addToPage(page, { x: x1, y: y1, width: w, height: h });
      if (nf.defaultValue && opts.includes(nf.defaultValue)) dd.select(nf.defaultValue);
    } else {
      const tf = form.createTextField(name);
      if (nf.defaultValue) tf.setText(String(nf.defaultValue));
      tf.addToPage(page, { x: x1, y: y1, width: w, height: h });
    }
  }
  try { form.updateFieldAppearances(); } catch { /* 字体缺失时忽略 */ }
  return pdfDoc.save({ useObjectStreams: true });
}

/** 文档清理（对齐 Acrobat redact.aapp24 SanitizeDocumentCmd） */
export async function sanitizePdf(bytes, opts = {}) {
  const { clearMeta = true, clearAnnots = false } = opts;
  const pdfDoc = await loadDoc(bytes);
  if (clearMeta) {
    pdfDoc.setTitle('');
    pdfDoc.setAuthor('');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.setCreator('');
    pdfDoc.setProducer('');
    try {
      const infoRef = pdfDoc.context.trailerInfo.Info;
      if (infoRef) {
        const dict = pdfDoc.context.lookup(infoRef);
        if (dict && dict.delete) {
          for (const k of ['CreationDate', 'ModDate']) dict.delete(PDFName.of(k));
        }
      }
      pdfDoc.catalog.delete(PDFName.of('Metadata'));
    } catch { /* 某些 PDF 无 Metadata */ }
  }
  if (clearAnnots) {
    for (const p of pdfDoc.getPages()) {
      p.node.delete(PDFName.of('Annots'));
    }
  }
  return pdfDoc.save({ useObjectStreams: true });
}

/** 创建空白 PDF */
export async function createBlankPdf(opts = {}) {
  const { count = 1, width = 595.28, height = 841.89 } = opts;
  const out = await PDFDocument.create();
  const n = Math.max(1, Math.min(200, Math.floor(Number(count) || 1)));
  for (let i = 0; i < n; i++) out.addPage([width, height]);
  out.setProducer(AUTHOR);
  out.setCreationDate(new Date());
  return out.save({ useObjectStreams: true });
}

/** 由多张图片创建 PDF（PNG/JPG/WebP） */
export async function createPdfFromImages(dataUrls = []) {
  const out = await PDFDocument.create();
  for (const url of dataUrls) {
    let pngUrl = url;
    const isJpg = /^data:image\/jpe?g/.test(url);
    const isPng = /^data:image\/png/.test(url);
    let img;
    if (isJpg) img = await out.embedJpg(dataUrlBytes(url));
    else if (isPng) img = await out.embedPng(dataUrlBytes(url));
    else {
      const el = await loadImage(url);
      const c = document.createElement('canvas');
      c.width = el.naturalWidth || el.width;
      c.height = el.naturalHeight || el.height;
      c.getContext('2d').drawImage(el, 0, 0);
      pngUrl = c.toDataURL('image/png');
      img = await out.embedPng(dataUrlBytes(pngUrl));
    }
    const maxW = 595.28;
    const scale = img.width > maxW ? maxW / img.width : 1;
    const w = img.width * scale;
    const h = img.height * scale;
    const page = out.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  out.setProducer(AUTHOR);
  out.setCreationDate(new Date());
  return out.save({ useObjectStreams: true });
}

/** 由纯文本分页创建 PDF（使用 canvas 位图保证中文 100% 清晰无乱码） */
export async function createPdfFromText(text = '', opts = {}) {
  const { width = 595.28, height = 841.89, fontSize = 12, margin = 48, lineHeight = 1.55, title = '' } = opts;
  const out = await PDFDocument.create();
  const contentW = width - margin * 2;
  const contentH = height - margin * 2;
  const lineH = fontSize * lineHeight;
  const maxLines = Math.max(1, Math.floor(contentH / lineH));
  const ctx = measureCtx();
  ctx.font = `400 ${fontSize}px "Microsoft YaHei", "Segoe UI", sans-serif`;
  const wrapped = [];
  for (const para of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (!para) { wrapped.push(''); continue; }
    let line = '';
    for (const ch of para) {
      if (line && ctx.measureText(line + ch).width > contentW) {
        wrapped.push(line);
        line = ch;
      } else { line += ch; }
    }
    if (line) wrapped.push(line);
  }
  if (!wrapped.length) wrapped.push('');
  const scale = 2;
  for (let i = 0; i < wrapped.length; i += maxLines) {
    const chunk = wrapped.slice(i, i + maxLines);
    const c = document.createElement('canvas');
    c.width = Math.round(contentW * scale);
    c.height = Math.round(contentH * scale);
    const pctx = c.getContext('2d');
    pctx.scale(scale, scale);
    pctx.fillStyle = '#111111';
    pctx.font = `400 ${fontSize}px "Microsoft YaHei", "Segoe UI", sans-serif`;
    pctx.textBaseline = 'top';
    chunk.forEach((ln, k) => pctx.fillText(ln, 0, k * lineH));
    const img = await out.embedPng(dataUrlBytes(c.toDataURL('image/png')));
    const page = out.addPage([width, height]);
    page.drawImage(img, { x: margin, y: margin, width: contentW, height: contentH });
  }
  if (title) out.setTitle(title);
  out.setProducer(AUTHOR);
  out.setCreationDate(new Date());
  return out.save({ useObjectStreams: true });
}
