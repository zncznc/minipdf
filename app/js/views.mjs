import { $, h, fmtBytes } from './util.mjs';
import { icon } from './icons.mjs';
import * as ops from './ops.mjs';
import { loadPdf, getTextContent, renderPageOffscreen } from './engine.mjs';

export const TOOL_CATEGORIES = [
  {
    title: '创建和编辑',
    items: [
      { key: 'create', icon: 'filePlus', color: '#1473e6', name: '创建 PDF', desc: '从图片、空白页或纯文本生成新 PDF', needsDoc: false },
      { key: 'combine', icon: 'merge', color: '#268e6c', name: '合并文件', desc: '编排多份 PDF 顺序并合成为新文档', needsDoc: false },
      { key: 'organize', icon: 'pages', color: '#0d66d0', name: '组织页面', desc: '全画布缩略图旋转、排序、插入、裁剪、删除', needsDoc: true },
      { key: 'edit', icon: 'text', color: '#8e5bd8', name: '编辑 PDF', desc: '覆盖式添加文字、图片与签名', needsDoc: true },
      { key: 'watermark', icon: 'watermark', color: '#0a7a8c', name: '水印 / 页眉页脚 / 背景 / 贝茨', desc: '写入文字水印、页码、底层背景与贝茨编号', needsDoc: true },
      { key: 'export', icon: 'download', color: '#da7b11', name: '导出 PDF', desc: '导出为 PNG 图片或纯文本', needsDoc: true },
      { key: 'split', icon: 'split', color: '#5c6bc0', name: '拆分文档', desc: '按固定页数批量拆分保存', needsDoc: true },
      { key: 'ocr', icon: 'scan', color: '#8b949c', name: '扫描和 OCR', desc: '需 OCR 引擎（未实现）', needsDoc: false, soon: true },
    ],
  },
  {
    title: '表单和签名',
    items: [
      { key: 'fill', icon: 'signature', color: '#268e6c', name: '填写和签名', desc: '快捷标记（✓✕○—•）、表单填写与手写签名', needsDoc: true },
      { key: 'forms', icon: 'form', color: '#1473e6', name: '准备表单', desc: '添加文本/复选/下拉字段，导入导出 JSON', needsDoc: true },
      { key: 'stamp', icon: 'stamp', color: '#d7373f', name: '图章', desc: '已批准 / 机密 / 草稿 / 自定义印章', needsDoc: true },
    ],
  },
  {
    title: '审阅和批准',
    items: [
      { key: 'annotate', icon: 'highlight', color: '#e6a800', name: '注释', desc: '高亮、图形、直线、箭头、手绘、橡皮擦', needsDoc: true },
      { key: 'compare', icon: 'compare', color: '#0d66d0', name: '比较文件', desc: '并排比较两份 PDF 的文本与像素差异', needsDoc: false },
      { key: 'measure', icon: 'ruler', color: '#0a7a8c', name: '测量', desc: '拖拽测距（mm / cm / in / pt）', needsDoc: true },
    ],
  },
  {
    title: '保护和标准化',
    items: [
      { key: 'redact', icon: 'redact', color: '#d7373f', name: '修订与清理', desc: '栅格化真修订、清空隐藏元数据与注释', needsDoc: true },
      { key: 'compress', icon: 'compress', color: '#268e6c', name: '优化 PDF', desc: '重采样压缩体积并报告压缩率', needsDoc: true },
      { key: 'props', icon: 'info', color: '#4a5158', name: '文档属性', desc: '查看与编辑 PDF 元数据', needsDoc: true },
      { key: 'protect', icon: 'lock', color: '#8b949c', name: '保护', desc: 'AES/RC4 加密写回（引擎不支持）', needsDoc: false, soon: true },
    ],
  },
];

/** 全屏「工具中心」视图（对齐 appcenter.aapp24） */
export function renderToolsCenter({ onOpenTool, toast }) {
  const host = $('#toolsCenter');
  host.replaceChildren();
  const wrap = h('div', { class: 'tc-wrap' });
  wrap.append(h('div', { class: 'tc-head' },
    h('div', {},
      h('h1', { text: '工具中心' }),
      h('p', { class: 'muted', style: { margin: '4px 0 0' }, text: '对照 Acrobat DC 2023 工作流组织，所有可用工具均在本机真实读写 PDF 字节' }),
    ),
  ));
  for (const cat of TOOL_CATEGORIES) {
    const sec = h('section', { class: 'tc-sec' });
    sec.append(h('h2', { text: cat.title }));
    const grid = h('div', { class: 'tc-grid' });
    for (const it of cat.items) {
      grid.append(h('button', {
        class: 'tc-card' + (it.soon ? ' disabled' : ''),
        dataset: { toolKey: it.key },
        onclick: () => {
          if (it.soon) return toast(`${it.name}：${it.desc}`, 'err');
          onOpenTool(it.key, { needsDoc: it.needsDoc });
        },
      },
      h('div', { class: 'tc-ic', style: { background: it.color }, html: icon(it.icon, 20) }),
      h('b', { text: it.name }),
      h('p', { text: it.desc }),
      h('div', { class: 'tc-foot' },
        h('span', { class: 'muted', style: { fontSize: '11px' }, text: it.soon ? '引擎限制' : '打开' }),
        h('span', { style: { color: it.soon ? 'var(--muted)' : 'var(--accent)' }, html: icon('chevronRight', 14) }),
      )));
    }
    sec.append(grid);
    wrap.append(sec);
  }
  host.append(wrap);
}

/** Acrobat 上下文居中二级工具栏（#subbar） */
export function renderSubbar(key, ctx) {
  const bar = $('#subbar');
  const { S, setTool, closeSubbar, openToolPanel, actions, toast } = ctx;
  const modes = new Set(['annotate', 'edit', 'organize', 'fill', 'forms', 'redact', 'measure', 'watermark', 'stamp']);
  if (!key || !modes.has(key) || S.viewMode !== 'doc' && key !== 'organize') {
    bar.classList.add('hidden');
    document.body.classList.remove('has-subbar');
    bar.replaceChildren();
    return;
  }
  bar.replaceChildren();
  bar.classList.remove('hidden');
  document.body.classList.add('has-subbar');

  const btn = (label, ic, onclick, cls = '') => h('button', {
    class: 'sb-btn' + (cls ? ' ' + cls : ''),
    onclick,
    title: label,
  }, ic ? h('span', { html: icon(ic, 15) }) : null, h('span', { text: label }));

  const sep = () => h('div', { class: 'sb-sep' });

  if (key === 'annotate') {
    bar.append(h('span', { class: 'sb-title', text: '注释' }));
    const list = [
      ['highlight', '高亮', 'highlight'], ['underline', '下划线', 'underline'], ['strikeout', '删除线', 'strike'],
      ['note', '便签', 'note'], ['textbox', '文本', 'text'], ['rect', '矩形', 'square'],
      ['circle', '椭圆', 'circle'], ['line', '直线', 'minus'], ['arrow', '箭头', 'arrow'],
      ['ink', '手绘', 'pen'], ['eraser', '橡皮', 'eraser'], ['stamp', '图章', 'stamp'],
    ];
    for (const [t, label, ic] of list) {
      bar.append(btn(label, ic, () => setTool(t), S.tool === t ? 'active' : ''));
    }
    bar.append(sep());
    bar.append(btn('保持选中', 'pin', () => { S.stickyTool = !S.stickyTool; renderSubbar(key, ctx); }, S.stickyTool ? 'active' : ''));
  } else if (key === 'edit') {
    bar.append(h('span', { class: 'sb-title', text: '编辑 PDF' }));
    bar.append(btn('添加文本', 'text', () => setTool('textbox'), S.tool === 'textbox' ? 'active' : ''));
    bar.append(btn('添加图片', 'image', () => actions.addImage()));
    bar.append(btn('文字格式', 'bold', () => openToolPanel('textprops')));
    bar.append(sep());
    bar.append(btn('裁剪', 'crop', () => actions.cropPages()));
    bar.append(btn('水印/页眉/背景', 'watermark', () => openToolPanel('watermark')));
  } else if (key === 'organize') {
    bar.append(h('span', { class: 'sb-title', text: '组织页面' }));
    const sel = h('select', { class: 'sb-sel' },
      h('option', { value: '', text: '选择范围…' }),
      h('option', { value: 'all', text: '全部页面' }),
      h('option', { value: 'none', text: '取消全选' }),
      h('option', { value: 'even', text: '偶数页' }),
      h('option', { value: 'odd', text: '奇数页' }),
      h('option', { value: 'land', text: '横向页' }),
      h('option', { value: 'port', text: '纵向页' }),
    );
    sel.addEventListener('change', () => { actions.selectRange(sel.value); sel.value = ''; });
    bar.append(sel, sep());
    bar.append(btn('左转', 'rotateCcw', () => actions.rotateSelected(-90)));
    bar.append(btn('右转', 'rotateCw', () => actions.rotateSelected(90)));
    bar.append(btn('删除', 'trash', () => actions.deleteSelected(), 'danger'));
    bar.append(sep());
    bar.append(btn('提取', 'extract', () => actions.extractSelected()));
    bar.append(btn('插入 PDF', 'merge', () => actions.insertPdf()));
    bar.append(btn('空白页', 'filePlus', () => actions.insertBlank()));
    bar.append(btn('替换', 'swap', () => actions.replacePage()));
    bar.append(btn('裁剪', 'crop', () => actions.cropPages()));
    bar.append(btn('贝茨编号', 'hash', () => openToolPanel('watermark')));
  } else if (key === 'fill') {
    bar.append(h('span', { class: 'sb-title', text: '填写和签名' }));
    const marks = [
      ['textbox', 'Ab', 'text'], ['cross', '✕', 'cross'], ['checkmark', '✓', 'check'],
      ['circlemark', '○', 'circle'], ['linemark', '—', 'minus'], ['dotmark', '•', 'dot'],
    ];
    for (const [t, label, ic] of marks) {
      bar.append(btn(label, ic, () => setTool(t), S.tool === t ? 'active' : ''));
    }
    bar.append(sep());
    bar.append(btn('签名', 'signature', () => actions.addSign()));
    bar.append(btn('图片', 'image', () => actions.addImage()));
  } else if (key === 'forms') {
    bar.append(h('span', { class: 'sb-title', text: '准备表单' }));
    bar.append(btn('文本框', 'text', () => setTool('form_text'), S.tool === 'form_text' ? 'active' : ''));
    bar.append(btn('复选框', 'check', () => setTool('form_check'), S.tool === 'form_check' ? 'active' : ''));
    bar.append(btn('下拉框', 'chevronDown', () => setTool('form_dropdown'), S.tool === 'form_dropdown' ? 'active' : ''));
    bar.append(sep());
    bar.append(btn('清空表单', 'trash', () => actions.clearForm()));
    bar.append(btn('写入新字段', 'save', () => actions.commitNewFields(), 'primary'));
  } else if (key === 'redact') {
    bar.append(h('span', { class: 'sb-title', text: '修订与清理' }));
    bar.append(btn('标记修订区', 'redact', () => setTool('redact'), S.tool === 'redact' ? 'active' : ''));
    bar.append(btn('应用修订', 'check', () => actions.applyRedaction(), 'danger'));
    bar.append(sep());
    bar.append(btn('清理元数据/注释', 'broom', () => actions.sanitizeDoc()));
  } else if (key === 'measure') {
    bar.append(h('span', { class: 'sb-title', text: '测量' }));
    bar.append(btn('测距工具', 'ruler', () => setTool('measure'), S.tool === 'measure' ? 'active' : ''));
    const unitSel = h('select', { class: 'sb-sel' },
      ...[['mm', 'mm'], ['cm', 'cm'], ['in', 'in'], ['pt', 'pt']].map(([v, l]) => h('option', { value: v, text: l, selected: S.measureUnit === v })));
    unitSel.addEventListener('change', () => { S.measureUnit = unitSel.value; ctx.viewer.renderAnnotations(); openToolPanel('measure'); });
    bar.append(unitSel);
  } else if (key === 'watermark') {
    bar.append(h('span', { class: 'sb-title', text: '水印 / 页眉页脚 / 背景 / 贝茨编号' }));
    bar.append(h('span', { class: 'muted', style: { fontSize: '11.5px' }, text: '在右侧面板配置参数并写入' }));
  } else if (key === 'stamp') {
    bar.append(h('span', { class: 'sb-title', text: '图章' }));
    for (const [label, color] of [['已批准', '#2fb344'], ['机密', '#d7373f'], ['草稿', '#ff9f1a'], ['已复核', '#1473e6'], ['作废', '#666666']]) {
      bar.append(btn(label, 'stamp', () => { S.stampPreset = { ...S.stampPreset, label, color }; setTool('stamp'); openToolPanel('stamp'); }, S.stampPreset.label === label ? 'active' : ''));
    }
  }

  bar.append(sep());
  bar.append(btn('关闭', 'close', () => { closeSubbar(); toast('已退出当前工具模式'); }, 'sb-close'));
}

/** 组织页面全画布大缩略图网格（对齐 PagesApp ThumbnailViewForApp） */
export function renderOrganizeCanvas({ S, getActive, viewer, onMovePage, onRotateOne, onDeleteOne, onSelectPage, openToolPanel }) {
  const host = $('#appCanvas');
  host.replaceChildren();
  const d = getActive();
  if (!d) {
    host.append(h('div', { class: 'empty', text: '请先打开一份 PDF 文档' }));
    return;
  }
  const grid = h('div', { class: 'org-grid' });
  d.pages.forEach((p, i) => {
    const thumbBox = h('div', { class: 'org-thumb' });
    const cv = h('canvas');
    thumbBox.append(cv);
    const chk = h('input', { type: 'checkbox', class: 'org-chk', checked: S.selectedPages.has(i) });
    chk.addEventListener('click', (e) => { e.stopPropagation(); onSelectPage(i, e); });
    const acts = h('div', { class: 'org-acts' },
      h('button', { title: '左转 90°', html: icon('rotateCcw', 13), onclick: (e) => { e.stopPropagation(); onRotateOne(i, -90); } }),
      h('button', { title: '右转 90°', html: icon('rotateCw', 13), onclick: (e) => { e.stopPropagation(); onRotateOne(i, 90); } }),
      h('button', { title: '删除此页', html: icon('trash', 13), onclick: (e) => { e.stopPropagation(); onDeleteOne(i); } }),
    );
    const card = h('div', {
      class: 'org-card' + (S.selectedPages.has(i) ? ' selected' : ''),
      dataset: { idx: String(i) },
      draggable: 'true',
      onclick: (e) => onSelectPage(i, e),
    }, chk, acts, thumbBox, h('div', { class: 'org-num', text: `第 ${i + 1} 页 · ${Math.round(p.w)}×${Math.round(p.h)} pt` }));
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/minipdf-org', String(i));
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drag-over'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      const from = Number(e.dataTransfer.getData('text/minipdf-org'));
      if (Number.isNaN(from) || from === i) return;
      await onMovePage(from, i);
      openToolPanel('organize');
    });
    grid.append(card);
    setTimeout(() => viewer.renderThumb(i + 1, cv, 140), 10 + i * 15);
  });
  host.append(grid);
}

/** 比较文件：文本行差异 + 像素差异比对 */
export async function comparePdfBytes(oldBytes, newBytes) {
  const oldDoc = await loadPdf(oldBytes);
  const newDoc = await loadPdf(newBytes);
  const maxPages = Math.max(oldDoc.numPages, newDoc.numPages);
  const changedPages = [];
  const diffLines = [];
  let added = 0, removed = 0;

  for (let p = 1; p <= maxPages; p++) {
    const oldLines = p <= oldDoc.numPages
      ? (await getTextContent(oldDoc.pdf, p)).items.map((it) => it.str).join(' ').split(/\s+/).filter(Boolean)
      : [];
    const newLines = p <= newDoc.numPages
      ? (await getTextContent(newDoc.pdf, p)).items.map((it) => it.str).join(' ').split(/\s+/).filter(Boolean)
      : [];
    const oldSet = new Map();
    const newSet = new Map();
    oldLines.forEach((w) => oldSet.set(w, (oldSet.get(w) || 0) + 1));
    newLines.forEach((w) => newSet.set(w, (newSet.get(w) || 0) + 1));
    const pageChanges = [];
    for (const [w, c] of oldSet) {
      const nc = newSet.get(w) || 0;
      if (nc < c) { removed += c - nc; pageChanges.push({ kind: 'del', text: `- ${w} (×${c - nc})` }); }
    }
    for (const [w, c] of newSet) {
      const oc = oldSet.get(w) || 0;
      if (oc < c) { added += c - oc; pageChanges.push({ kind: 'add', text: `+ ${w} (×${c - oc})` }); }
    }

    let pixelDiff = 0;
    let oldCv = null, newCv = null;
    if (p <= oldDoc.numPages && p <= newDoc.numPages) {
      oldCv = await renderPageOffscreen(oldDoc.pdf, p, 0.7);
      newCv = await renderPageOffscreen(newDoc.pdf, p, 0.7);
      const w = Math.min(oldCv.width, newCv.width);
      const h = Math.min(oldCv.height, newCv.height);
      const od = oldCv.getContext('2d').getImageData(0, 0, w, h).data;
      const nd = newCv.getContext('2d').getImageData(0, 0, w, h).data;
      const nctx = newCv.getContext('2d');
      const imgData = nctx.getImageData(0, 0, w, h);
      const out = imgData.data;
      let diff = 0;
      for (let k = 0; k < od.length; k += 4) {
        if (Math.abs(od[k] - nd[k]) + Math.abs(od[k + 1] - nd[k + 1]) + Math.abs(od[k + 2] - nd[k + 2]) > 48) {
          diff++;
          out[k] = 215; out[k + 1] = 55; out[k + 2] = 63; out[k + 3] = 220;
        }
      }
      pixelDiff = diff / Math.max(1, w * h);
      if (pixelDiff > 0.0005) nctx.putImageData(imgData, 0, 0);
    } else {
      pixelDiff = 1;
    }

    if (pageChanges.length || pixelDiff > 0.0005) {
      changedPages.push({ page: p, pixelDiff, oldCv, newCv, changes: pageChanges });
      diffLines.push(...pageChanges.map((c) => ({ page: p, ...c })));
    }
  }
  return { oldPages: oldDoc.numPages, newPages: newDoc.numPages, changedPages, added, removed, diffLines };
}

/** 比较文件全画布视图（对齐 compare.aapp24） */
export function renderCompareCanvas({ P, S, getActive, onClose, toast }) {
  const host = $('#appCanvas');
  host.replaceChildren();
  const state = S._cmpState || (S._cmpState = { oldFile: null, newFile: null, result: null });
  if (!state.oldFile && getActive()) {
    const d = getActive();
    state.oldFile = { name: d.name, bytes: d.bytes };
  }

  const pick = async (slot) => {
    const files = await P.openPdf({ title: slot === 'old' ? '选择旧文件' : '选择新文件' });
    if (!files || !files.length) return;
    state[slot === 'old' ? 'oldFile' : 'newFile'] = { name: files[0].name, bytes: new Uint8Array(files[0].data) };
    state.result = null;
    renderCompareCanvas({ P, S, getActive, onClose, toast });
  };

  const wrap = h('div', { class: 'cmp-wrap' });
  wrap.append(h('div', { class: 'tc-head' },
    h('div', {}, h('h1', { text: '比较文件' }), h('p', { class: 'muted', style: { margin: '4px 0 0' }, text: '本地对比两份 PDF 的页数、文本增删与像素差异' })),
    h('button', { class: 'btn small', text: '返回', onclick: onClose }),
  ));

  wrap.append(h('div', { class: 'cmp-pickers' },
    h('div', { class: 'cmp-box' + (state.oldFile ? ' ready' : '') },
      h('span', { html: icon('mark', 26) }),
      h('b', { text: state.oldFile ? state.oldFile.name : '旧文件' }),
      h('button', { class: 'btn small', text: '选择旧文件…', onclick: () => pick('old') }),
    ),
    h('button', {
      class: 'btn small', title: '交换旧文件与新文件', html: icon('swap', 16),
      onclick: () => { const t = state.oldFile; state.oldFile = state.newFile; state.newFile = t; state.result = null; renderCompareCanvas({ P, S, getActive, onClose, toast }); },
    }),
    h('div', { class: 'cmp-box' + (state.newFile ? ' ready' : '') },
      h('span', { html: icon('mark', 26) }),
      h('b', { text: state.newFile ? state.newFile.name : '新文件' }),
      h('button', { class: 'btn small', text: '选择新文件…', onclick: () => pick('new') }),
    ),
  ));

  wrap.append(h('div', { style: { textAlign: 'center', marginBottom: '20px' } },
    h('button', {
      class: 'btn primary', text: '开始比较',
      onclick: async () => {
        if (!state.oldFile || !state.newFile) return toast('请先选择旧文件与新文件', 'err');
        toast('正在逐页比对…');
        state.result = await comparePdfBytes(state.oldFile.bytes, state.newFile.bytes);
        renderCompareCanvas({ P, S, getActive, onClose, toast });
      },
    }),
  ));

  if (state.result) {
    const r = state.result;
    wrap.append(h('div', { class: 'cmp-summary' },
      h('div', { class: 'cmp-stat' }, h('b', { text: `${r.oldPages} → ${r.newPages}` }), h('span', { text: '页数变化' })),
      h('div', { class: 'cmp-stat' }, h('b', { text: String(r.changedPages.length) }), h('span', { text: '差异页数' })),
      h('div', { class: 'cmp-stat' }, h('b', { style: { color: 'var(--success)' }, text: `+${r.added}` }), h('span', { text: '新增词项' })),
      h('div', { class: 'cmp-stat' }, h('b', { style: { color: 'var(--danger)' }, text: `-${r.removed}` }), h('span', { text: '删除词项' })),
    ));
    if (r.changedPages.length) {
      const first = r.changedPages[0];
      if (first.oldCv && first.newCv) {
        const pair = h('div', { class: 'cmp-pair' });
        pair.append(
          h('figure', {}, h('figcaption', { text: `第 ${first.page} 页 · 旧文件` }), first.oldCv),
          h('figure', {}, h('figcaption', { text: `第 ${first.page} 页 · 新文件（红点为差异区域，差异率 ${(first.pixelDiff * 100).toFixed(2)}%）` }), first.newCv),
        );
        wrap.append(pair);
      }
      const list = h('div', { class: 'cmp-diff' });
      r.diffLines.slice(0, 120).forEach((ln) => list.append(h('div', { class: ln.kind, text: `[P${ln.page}] ${ln.text}` })));
      wrap.append(list);
    } else {
      wrap.append(h('div', { class: 'empty', text: '两份文档完全一致，未检出文本或像素差异。' }));
    }
  }
  host.append(wrap);
}

/** 合并文件工作台（对齐 combine.aapp24） */
export function renderCombineCanvas({ P, S, openFromBytes, onClose, toast }) {
  const host = $('#appCanvas');
  host.replaceChildren();
  const items = S._combineItems || (S._combineItems = []);
  const wrap = h('div', { class: 'cmb-wrap' });
  wrap.append(h('div', { class: 'tc-head' },
    h('div', {}, h('h1', { text: '合并文件' }), h('p', { class: 'muted', style: { margin: '4px 0 0' }, text: '添加多份 PDF，调整顺序后合成为一份新文档' })),
    h('button', { class: 'btn small', text: '返回', onclick: onClose }),
  ));
  wrap.append(h('div', { class: 'row', style: { display: 'flex', gap: '8px' } },
    h('button', {
      class: 'btn small', text: '添加 PDF 文件…',
      onclick: async () => {
        const files = await P.openPdf({ title: '选择要合并的 PDF（可多选）' });
        for (const f of files) {
          const data = new Uint8Array(f.data);
          const sz = (await ops.pageSizes(data)).length;
          items.push({ name: f.name, bytes: data, pages: sz, size: data.length });
        }
        renderCombineCanvas({ P, S, openFromBytes, onClose, toast });
      },
    }),
    h('button', {
      class: 'btn small', text: '添加已打开标签',
      onclick: () => {
        for (const d of S.docs) items.push({ name: d.name, bytes: d.bytes.slice(), pages: d.numPages, size: d.bytes.length });
        renderCombineCanvas({ P, S, openFromBytes, onClose, toast });
      },
    }),
    h('button', {
      class: 'btn small primary', text: '合并并打开',
      onclick: async () => {
        if (items.length < 2) return toast('请至少添加 2 份 PDF', 'err');
        try {
          let merged = items[0].bytes.slice();
          for (let i = 1; i < items.length; i++) merged = await ops.insertPages(merged, items[i].bytes, null, 999999);
          await openFromBytes(merged, { name: `合并_${items.length}份.pdf` });
          toast(`已合并 ${items.length} 份文件`, 'ok');
          onClose();
        } catch (e) { toast('合并失败：' + e.message, 'err'); }
      },
    }),
  ));

  const list = h('div', { class: 'cmb-list' });
  if (!items.length) list.append(h('div', { class: 'empty', text: '尚未添加文件，点击上方按钮添加 PDF' }));
  items.forEach((it, i) => {
    list.append(h('div', { class: 'cmb-item' },
      h('span', { html: icon('mark', 20) }),
      h('div', { class: 'ci-main' }, h('b', { text: it.name }), h('span', { text: `${it.pages} 页 · ${fmtBytes(it.size)}` })),
      h('button', { class: 'mini-btn', title: '上移', html: icon('arrowUp', 14), onclick: () => { if (i === 0) return; [items[i - 1], items[i]] = [items[i], items[i - 1]]; renderCombineCanvas({ P, S, openFromBytes, onClose, toast }); } }),
      h('button', { class: 'mini-btn', title: '下移', html: icon('arrowDown', 14), onclick: () => { if (i === items.length - 1) return; [items[i + 1], items[i]] = [items[i], items[i + 1]]; renderCombineCanvas({ P, S, openFromBytes, onClose, toast }); } }),
      h('button', { class: 'mini-btn', title: '移除', html: icon('close', 14), onclick: () => { items.splice(i, 1); renderCombineCanvas({ P, S, openFromBytes, onClose, toast }); } }),
    ));
  });
  wrap.append(list);
  host.append(wrap);
}

/** 创建 PDF 工作台（对齐 createpdf.aapp24） */
export function renderCreatePdfCanvas({ S, openFromBytes, onClose, toast }) {
  const host = $('#appCanvas');
  host.replaceChildren();
  const mode = S._createMode || (S._createMode = 'blank');
  const wrap = h('div', { class: 'cp-wrap' });
  wrap.append(h('div', { class: 'tc-head' },
    h('div', {}, h('h1', { text: '创建 PDF' }), h('p', { class: 'muted', style: { margin: '4px 0 0' }, text: '在本机从空白页、多张图片或纯文本创建标准 PDF' })),
    h('button', { class: 'btn small', text: '返回', onclick: onClose }),
  ));
  wrap.append(h('div', { class: 'cp-tabs' },
    ...[['blank', '空白页面'], ['images', '从图片合成'], ['text', '从文本生成']].map(([k, label]) =>
      h('button', { class: 'chip' + (mode === k ? ' active' : ''), text: label, onclick: () => { S._createMode = k; renderCreatePdfCanvas({ S, openFromBytes, onClose, toast }); } }),
    ),
  ));

  const panel = h('div', { class: 'cp-panel' });
  if (mode === 'blank') {
    const sizeSel = h('select', { class: 'sel' },
      h('option', { value: '595.28,841.89', text: 'A4 (210 × 297 mm)' }),
      h('option', { value: '612,792', text: 'Letter (8.5 × 11 in)' }),
      h('option', { value: '841.89,1190.55', text: 'A3 (297 × 420 mm)' }),
    );
    const cnt = h('input', { type: 'number', min: '1', max: '100', value: '1', style: { width: '100px' } });
    panel.append(
      h('label', { class: 'fld' }, '页面尺寸', sizeSel),
      h('label', { class: 'fld' }, '页数', cnt),
      h('button', {
        class: 'btn primary', text: '创建空白 PDF',
        onclick: async () => {
          const [w, hh] = sizeSel.value.split(',').map(Number);
          const bytes = await ops.createBlankPdf({ count: Number(cnt.value) || 1, width: w, height: hh });
          await openFromBytes(bytes, { name: '新建空白文档.pdf' });
          toast('已创建空白 PDF', 'ok');
          onClose();
        },
      }),
    );
  } else if (mode === 'images') {
    const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true });
    panel.append(
      h('p', { text: '选择一张或多张 PNG / JPG / WebP 图片，每张图片生成一页 PDF。' }),
      inp,
      h('button', {
        class: 'btn primary', text: '合成 PDF',
        onclick: async () => {
          const files = Array.from(inp.files || []);
          if (!files.length) return toast('请先选择图片', 'err');
          const urls = await Promise.all(files.map((f) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(f); })));
          const bytes = await ops.createPdfFromImages(urls);
          await openFromBytes(bytes, { name: '图片合成.pdf' });
          toast(`已由 ${files.length} 张图片生成 PDF`, 'ok');
          onClose();
        },
      }),
    );
  } else {
    const titleInp = h('input', { type: 'text', placeholder: '文档标题（可选）', value: '' });
    const ta = h('textarea', { placeholder: '在此输入或粘贴文本，自动按 A4 页面换行分页（中文无乱码）…' });
    panel.append(
      h('label', { class: 'fld' }, '标题', titleInp),
      ta,
      h('button', {
        class: 'btn primary', text: '生成 PDF',
        onclick: async () => {
          if (!ta.value.trim()) return toast('请输入文本内容', 'err');
          const bytes = await ops.createPdfFromText(ta.value, { title: titleInp.value.trim() });
          await openFromBytes(bytes, { name: (titleInp.value.trim() || '新建文本文档') + '.pdf' });
          toast('已由文本生成 PDF', 'ok');
          onClose();
        },
      }),
    );
  }
  wrap.append(panel);
  host.append(wrap);
}
