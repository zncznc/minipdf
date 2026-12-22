import { h, clamp } from './util.mjs';
import { icon } from './icons.mjs';
import * as ops from './ops.mjs';

/** 构建右侧格式与对象属性面板（文字格式 / 图片格式 / 测量） */
export function createPanels({ S, getActive, viewer, markDirty, pushSnapshot, reloadDoc, openToolPanel, modal, pickImage, deleteAnnot, setTool, toast }) {
  function selectedTextbox() {
    const d = getActive();
    if (!d) return null;
    return d.annots.find((x) => x.id === viewer.selectedId && x.type === 'textbox') || null;
  }

  function textStyleOf(a) {
    const out = { ...ops.TEXT_STYLE_DEFAULT };
    if (a) for (const k of Object.keys(out)) if (a[k] !== undefined && a[k] !== null) out[k] = a[k];
    return out;
  }

  /** 改样式：选中了就改对象并重排重绘，没选中就存成下次新建的默认值 */
  function applyTextStyle(patch) {
    Object.assign(S.textStyle, patch);
    if (patch.fontSize != null) S.fontSize = patch.fontSize;
    const a = selectedTextbox();
    if (a) {
      Object.assign(a, patch);
      markDirty();
      viewer.syncTextboxHeights();
      viewer.repaintTextBoxes();
    }
    if (S.panelTool === 'textprops') openToolPanel('textprops');
  }

  function styleToggle(iconName, on, title, onclick) {
    return h('button', {
      class: 'chip icon-chip' + (on ? ' active' : ''), title,
      html: icon(iconName, 16), onclick,
    });
  }

  function styleNumber(label, key, { min, max, step, suffix = '' }) {
    const st = textStyleOf(selectedTextbox());
    const inp = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(st[key]) });
    inp.addEventListener('change', () => {
      const v = clamp(Number(inp.value), min, max);
      if (!Number.isFinite(v)) return;
      inp.value = String(v);
      applyTextStyle({ [key]: v });
    });
    return h('label', { class: 'fld' }, suffix ? `${label}（${suffix}）` : label, inp);
  }

  function arrangeAnnot(a, where) {
    const d = getActive();
    if (!d) return;
    pushSnapshot();
    const i = d.annots.indexOf(a);
    if (i < 0) return;
    d.annots.splice(i, 1);
    if (where === 'front') d.annots.push(a); else d.annots.unshift(a);
    markDirty();
    viewer.renderAnnotations();
    openToolPanel(a.type === 'textbox' ? 'textprops' : 'objprops');
  }

  function buildTextPanel(body) {
    const a = selectedTextbox();
    const st = textStyleOf(a);
    const page = a ? a.page : (viewer.currentPage || 1);
    body.append(h('div', { class: 'tp-note' },
      a ? h('span', {}, h('b', { text: '已选中文本框' }), ` · 第 ${page} 页`)
        : h('span', { text: '未选中文本框：下面的设置会成为新建文本的默认样式' })));

    const fontSel = h('select', { class: 'sel' });
    for (const [val, label] of ops.FONT_CHOICES) {
      const o = h('option', { value: val, text: label });
      if (val === st.font) o.selected = true;
      fontSel.append(o);
    }
    fontSel.addEventListener('change', () => applyTextStyle({ font: fontSel.value }));
    body.append(h('label', { class: 'fld' }, '字体', fontSel));

    const size = h('input', { type: 'number', min: '4', max: '200', step: '0.5', value: String(st.fontSize) });
    size.addEventListener('change', () => {
      const v = clamp(Number(size.value) || 12, 4, 200);
      size.value = String(v);
      applyTextStyle({ fontSize: v });
    });
    const chips = h('div', { class: 'chips' });
    for (const n of [8, 10, 12, 14, 18, 24, 36]) {
      chips.append(h('button', {
        class: 'chip' + (Math.abs(st.fontSize - n) < 0.01 ? ' active' : ''), text: String(n),
        onclick: () => applyTextStyle({ fontSize: n }),
      }));
    }
    body.append(h('label', { class: 'fld' }, '字号（pt）', size), chips);

    const col = h('input', { type: 'color', value: st.color, class: 'color-input' });
    col.addEventListener('change', () => applyTextStyle({ color: col.value }));
    const sw = h('div', { class: 'swatches' });
    for (const c of ['#111111', '#ffffff', '#e8453c', '#ff9f1a', '#ffe14d', '#2fb344', '#1473e6', '#8e5bd8']) {
      sw.append(h('button', {
        class: 'sw' + (String(c).toLowerCase() === String(st.color).toLowerCase() ? ' active' : ''),
        title: c, style: { background: c }, onclick: () => applyTextStyle({ color: c }),
      }));
    }
    body.append(h('label', { class: 'fld' }, '文字颜色', col), sw);

    body.append(h('div', { class: 'fld-label', text: '字形' }));
    body.append(h('div', { class: 'chips' },
      styleToggle('bold', st.bold, '加粗', () => applyTextStyle({ bold: !st.bold })),
      styleToggle('italic', st.italic, '斜体', () => applyTextStyle({ italic: !st.italic })),
      styleToggle('underline', st.underline, '下划线', () => applyTextStyle({ underline: !st.underline })),
      styleToggle('superscript', st.script === 'sup', '上标', () => applyTextStyle({ script: st.script === 'sup' ? 'none' : 'sup' })),
      styleToggle('subscript', st.script === 'sub', '下标', () => applyTextStyle({ script: st.script === 'sub' ? 'none' : 'sub' })),
    ));
    body.append(h('div', { class: 'chips', style: { marginTop: '6px' } },
      h('button', { class: 'chip' + (st.list === 'bullet' ? ' active' : ''), text: '• 项目符号', onclick: () => applyTextStyle({ list: st.list === 'bullet' ? 'none' : 'bullet' }) }),
      h('button', { class: 'chip' + (st.list === 'number' ? ' active' : ''), text: '1. 编号', onclick: () => applyTextStyle({ list: st.list === 'number' ? 'none' : 'number' }) }),
    ));

    body.append(h('div', { class: 'fld-label', text: '对齐' }));
    body.append(h('div', { class: 'chips' },
      styleToggle('alignLeft', st.align === 'left', '左对齐', () => applyTextStyle({ align: 'left' })),
      styleToggle('alignCenter', st.align === 'center', '居中', () => applyTextStyle({ align: 'center' })),
      styleToggle('alignRight', st.align === 'right', '右对齐', () => applyTextStyle({ align: 'right' })),
      styleToggle('alignJustify', st.align === 'justify', '两端对齐', () => applyTextStyle({ align: 'justify' })),
    ));

    body.append(h('div', { class: 'hr' }));
    body.append(styleNumber('行距', 'lineSpacing', { min: 0.6, max: 4, step: 0.05 }));
    body.append(styleNumber('段间距', 'paraSpacing', { min: 0, max: 120, step: 1, suffix: 'pt' }));
    body.append(styleNumber('字符间距', 'charSpacing', { min: -5, max: 40, step: 0.2, suffix: 'pt' }));
    body.append(styleNumber('水平缩放', 'hScale', { min: 30, max: 300, step: 1, suffix: '%' }));
    body.append(styleNumber('不透明度', 'opacity', { min: 0.05, max: 1, step: 0.05 }));

    if (a) {
      const d = getActive();
      body.append(h('div', { class: 'hr' }));
      body.append(h('div', { class: 'fld-label', text: '对象' }));
      const wPt = Math.max(20, Math.round(a.rects[0][2] - a.rects[0][0]));
      const wInp = h('input', { type: 'number', min: '20', max: '560', step: '5', value: String(wPt) });
      wInp.addEventListener('change', () => {
        const v = clamp(Number(wInp.value) || wPt, 20, 560);
        a.rects[0][2] = Math.min(a.rects[0][0] + v, (d?.pages[a.page - 1]?.w || 595) - 4);
        markDirty();
        viewer.syncTextboxHeights();
        viewer.repaintTextBoxes();
        openToolPanel('textprops');
      });
      body.append(h('label', { class: 'fld' }, '宽度（pt）', wInp));
      body.append(h('div', { class: 'chips' },
        styleToggle('flipH', a.flipH, '水平翻转', () => { a.flipH = !a.flipH; markDirty(); viewer.repaintTextBoxes(); openToolPanel('textprops'); }),
        styleToggle('flipV', a.flipV, '垂直翻转', () => { a.flipV = !a.flipV; markDirty(); viewer.repaintTextBoxes(); openToolPanel('textprops'); }),
        styleToggle('rotateCw', !!a.rotate, '旋转 90°（' + (a.rotate || 0) + '°）', () => { a.rotate = (((a.rotate || 0) + 90) % 360); markDirty(); viewer.repaintTextBoxes(); openToolPanel('textprops'); }),
        styleToggle('front', false, '置于顶层', () => arrangeAnnot(a, 'front')),
        styleToggle('back', false, '置于底层', () => arrangeAnnot(a, 'back')),
      ));
    }

    body.append(h('div', { class: 'hr' }));
    body.append(h('p', { class: 'muted', style: { fontSize: '11.5px' }, text: '文字以高质量位图写进页面，中文不会掉字；改样式后立即重排，保存时按当前设置烘进文件。' }));
  }

  function selectedRaster() {
    const d = getActive();
    if (!d) return null;
    return d.annots.find((x) => x.id === viewer.selectedId && (x.type === 'image' || x.type === 'sign')) || null;
  }

  /** 转 90° 时把矩形宽高换过来，不然图会被拉扁 */
  function rotateRaster(a, deg) {
    const d = getActive();
    const r = a.rects[0];
    const before = ((a.rotate || 0) / 90) % 2 === 1;
    a.rotate = ((((a.rotate || 0) + deg) % 360) + 360) % 360;
    const after = (a.rotate / 90) % 2 === 1;
    if (before !== after) {
      const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
      const w = r[2] - r[0], hh = r[3] - r[1];
      const pw = d?.pages[a.page - 1]?.w || 595;
      const ph = d?.pages[a.page - 1]?.h || 842;
      let x1 = cx - hh / 2, x2 = cx + hh / 2, y1 = cy - w / 2, y2 = cy + w / 2;
      if (x1 < 2) { x2 += 2 - x1; x1 = 2; }
      if (x2 > pw - 2) { x1 -= x2 - (pw - 2); x2 = pw - 2; }
      if (y1 < 2) { y2 += 2 - y1; y1 = 2; }
      if (y2 > ph - 2) { y1 -= y2 - (ph - 2); y2 = ph - 2; }
      r[0] = x1; r[1] = y1; r[2] = x2; r[3] = y2;
    }
    a.updated = Date.now();
  }

  async function cropModal(a) {
    const body = h('div', { class: 'crop-wrap' });
    const imgWrap = h('div', { class: 'crop-stage' });
    const img = h('img', { src: a.dataUrl, class: 'crop-img' });
    const sh = {
      t: h('div', { class: 'crop-shade' }), b: h('div', { class: 'crop-shade' }),
      l: h('div', { class: 'crop-shade' }), r: h('div', { class: 'crop-shade' }),
    };
    imgWrap.append(img, sh.t, sh.b, sh.l, sh.r);
    const inputs = {};
    const rows = h('div', { class: 'crop-rows' });
    for (const [k, label] of [['l', '左'], ['r', '右'], ['t', '上'], ['b', '下']]) {
      const inp = h('input', { type: 'number', min: '0', max: '45', step: '1', value: '0' });
      inputs[k] = inp;
      rows.append(h('label', { class: 'fld' }, `裁掉${label}（%）`, inp));
    }
    const sync = () => {
      const v = (k) => Math.min(45, Math.max(0, Number(inputs[k].value) || 0));
      const l = v('l'), r = v('r'), t = v('t'), b = v('b');
      sh.t.style.cssText = `left:0;right:0;top:0;height:${t}%`;
      sh.b.style.cssText = `left:0;right:0;bottom:0;height:${b}%`;
      sh.l.style.cssText = `left:0;top:${t}%;bottom:${b}%;width:${l}%`;
      sh.r.style.cssText = `right:0;top:${t}%;bottom:${b}%;width:${r}%`;
    };
    for (const inp of Object.values(inputs)) inp.addEventListener('input', sync);
    body.append(imgWrap, rows);
    return modal({
      title: '裁剪图像',
      iconName: 'crop',
      wide: true,
      body,
      actions: [{ label: '取消', value: null }, { label: '应用裁剪', primary: true, value: 'ok' }],
      onMount: () => { sync(); setTimeout(() => inputs.l.focus(), 30); },
      collect: () => ({
        l: Math.min(45, Math.max(0, Number(inputs.l.value) || 0)) / 100,
        r: Math.min(45, Math.max(0, Number(inputs.r.value) || 0)) / 100,
        t: Math.min(45, Math.max(0, Number(inputs.t.value) || 0)) / 100,
        b: Math.min(45, Math.max(0, Number(inputs.b.value) || 0)) / 100,
      }),
    });
  }

  async function applyCrop(a) {
    const frac = await cropModal(a);
    if (!frac || (!frac.l && !frac.r && !frac.t && !frac.b)) return;
    pushSnapshot();
    const res = await ops.cropRaster(a.dataUrl, frac);
    const r = a.rects[0];
    const w = r[2] - r[0];
    a.dataUrl = res.dataUrl;
    r[1] = r[3] - Math.max(6, w / res.ratio);
    markDirty();
    viewer.renderAnnotations();
    openToolPanel('objprops');
    toast('已裁剪');
  }

  async function replaceRaster(a) {
    const im = await pickImage();
    if (!im) return;
    pushSnapshot();
    a.dataUrl = im;
    const r = a.rects[0];
    const w = r[2] - r[0];
    r[1] = r[3] - Math.max(6, w / (S.assetRatio || 2.6));
    markDirty();
    viewer.renderAnnotations();
    openToolPanel('objprops');
    toast('已替换图像');
  }

  function buildObjPanel(body) {
    const a = selectedRaster();
    body.append(h('div', { class: 'tp-note' },
      a ? h('span', {}, h('b', { text: a.type === 'sign' ? '已选中签名' : '已选中图片' }), ` · 第 ${a.page} 页`)
        : h('span', { text: '未选中图片或签名：先在页面上点一张' })));
    if (!a) {
      body.append(h('p', { class: 'muted', text: '选中后可以翻转、旋转、裁剪、替换，以及调整层次。' }));
      return;
    }
    const r = a.rects[0];
    const wPt = Math.round(r[2] - r[0]);
    const hPt = Math.round(r[3] - r[1]);
    body.append(h('p', { class: 'muted', style: { fontSize: '11.5px' }, text: `当前 ${wPt} × ${hPt} pt，旋转 ${Math.round(a.rotate || 0)}°` }));
    body.append(h('div', { class: 'chips' },
      styleToggle('flipH', a.flipH, '水平翻转', () => { a.flipH = !a.flipH; markDirty(); viewer.renderAnnotations(); openToolPanel('objprops'); }),
      styleToggle('flipV', a.flipV, '垂直翻转', () => { a.flipV = !a.flipV; markDirty(); viewer.renderAnnotations(); openToolPanel('objprops'); }),
      styleToggle('rotateCw', !!a.rotate, `旋转 90°（当前 ${Math.round(a.rotate || 0)}°）`, () => {
        pushSnapshot();
        rotateRaster(a, 90);
        markDirty();
        viewer.renderAnnotations();
        openToolPanel('objprops');
      }),
    ));
    body.append(h('div', { class: 'chips', style: { marginTop: '6px' } },
      h('button', { class: 'btn small', text: '裁剪…', onclick: () => applyCrop(a) }),
      h('button', { class: 'btn small', text: '替换图像…', onclick: () => replaceRaster(a) }),
    ));
    body.append(h('div', { class: 'hr' }));
    body.append(h('div', { class: 'fld-label', text: '层次' }));
    body.append(h('div', { class: 'chips' },
      styleToggle('front', false, '置于顶层', () => arrangeAnnot(a, 'front')),
      styleToggle('back', false, '置于底层', () => arrangeAnnot(a, 'back')),
    ));
    body.append(h('div', { class: 'row', style: { marginTop: '10px' } },
      h('button', { class: 'btn small danger', text: '删除这张图', onclick: () => deleteAnnot(a.id) }),
    ));
  }

  function buildMeasurePanel(body) {
    body.append(h('p', { text: '在页面上按住拖拽即可测量两点之间的直线距离，按 1 pt = 1/72 英寸换算。' }));
    const unitSel = h('select', { class: 'sel' },
      ...[
        ['mm', '毫米（mm）'],
        ['cm', '厘米（cm）'],
        ['in', '英寸（in）'],
        ['pt', 'PDF 点（pt）'],
      ].map(([v, label]) => h('option', { value: v, text: label, selected: S.measureUnit === v })));
    unitSel.addEventListener('change', () => {
      S.measureUnit = unitSel.value;
      viewer.renderAnnotations();
      openToolPanel('measure');
    });
    body.append(h('label', { class: 'fld' }, '显示单位', unitSel));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small primary', text: '开始测量', onclick: () => { setTool('measure'); toast('在页面上拖拽测量距离'); } }),
      h('button', { class: 'btn small', text: '清空标尺', onclick: () => {
        const d = getActive();
        if (!d) return;
        d.annots = d.annots.filter((a) => a.type !== 'measure' || a.inFile);
        S.lastMeasure = null;
        viewer.renderAnnotations();
        openToolPanel('measure');
      } }),
    ));
    if (S.lastMeasure) {
      const m = S.lastMeasure;
      body.append(h('div', { class: 'hr' }));
      body.append(
        h('div', { class: 'kv' }, h('span', { text: '直线距离' }), h('b', { text: m.label })),
        h('div', { class: 'kv' }, h('span', { text: '水平 ΔX' }), h('b', { text: m.dxLabel })),
        h('div', { class: 'kv' }, h('span', { text: '垂直 ΔY' }), h('b', { text: m.dyLabel })),
        h('div', { class: 'kv' }, h('span', { text: '角度' }), h('b', { text: `${m.angle}°` })),
      );
    }
    body.append(h('p', { class: 'muted', style: { fontSize: '11.5px' }, text: '标尺线可在选择工具下点击选中并按 Delete 删除，保存时会作为标准 Line 注释写入文件。' }));
  }

  function buildStampPanel(body) {
    const presets = [
      ['已批准', '#2fb344'],
      ['机密', '#d7373f'],
      ['草稿', '#ff9f1a'],
      ['已复核', '#1473e6'],
      ['作废', '#666666'],
    ];
    body.append(h('p', { text: '选择图章样式后在页面上点击即可盖章，支持拖动与 Delete 删除。' }));
    const chips = h('div', { class: 'chips' });
    for (const [label, color] of presets) {
      chips.append(h('button', {
        class: 'chip' + (S.stampPreset.label === label ? ' active' : ''),
        style: { borderColor: color, color },
        text: label,
        onclick: () => { S.stampPreset = { ...S.stampPreset, label, color }; setTool('stamp'); openToolPanel('stamp'); },
      }));
    }
    body.append(chips);
    const custom = h('input', { type: 'text', value: S.stampPreset.label, placeholder: '自定义图章文字' });
    custom.addEventListener('input', () => { S.stampPreset.label = custom.value || '图章'; });
    const withDate = h('input', { type: 'checkbox', checked: S.stampPreset.withDate !== false });
    withDate.addEventListener('change', () => { S.stampPreset.withDate = withDate.checked; });
    body.append(
      h('label', { class: 'fld' }, '图章文字', custom),
      h('label', { class: 'fld row', style: { alignItems: 'center', gap: '8px', flexDirection: 'row' } }, withDate, h('span', { text: '附带当前日期' })),
      h('button', { class: 'btn primary', text: '在页面上盖章', onclick: () => { setTool('stamp'); toast('在页面上点一下放置图章'); } }),
    );
  }

  function buildWatermarkPanel(body) {
    const d = getActive();
    body.append(h('p', { text: '直接写入页面内容流（中文不掉字），可用 Ctrl+Z 撤销。' }));
    const wmText = h('input', { type: 'text', value: '内部资料 · 请勿外传', placeholder: '水印文字' });
    const wmSize = h('input', { type: 'number', value: '42', min: '12', max: '120' });
    const wmAngle = h('input', { type: 'number', value: '-35', min: '-180', max: '180' });
    const wmOpacity = h('input', { type: 'number', value: '0.22', min: '0.05', max: '1', step: '0.05' });
    const wmColor = h('input', { type: 'color', value: '#d7373f', class: 'color-input' });
    const wmScope = h('select', { class: 'sel' }, h('option', { value: 'all', text: '全部页面' }), h('option', { value: 'cur', text: '仅当前页' }));
    body.append(
      h('div', { class: 'fld-label', text: '文字水印' }),
      h('label', { class: 'fld' }, '水印内容', wmText),
      h('div', { class: 'row' }, h('label', { class: 'fld' }, '字号', wmSize), h('label', { class: 'fld' }, '角度', wmAngle)),
      h('div', { class: 'row' }, h('label', { class: 'fld' }, '透明度', wmOpacity), h('label', { class: 'fld' }, '颜色', wmColor)),
      h('label', { class: 'fld' }, '应用范围', wmScope),
      h('button', {
        class: 'btn primary', text: '写入水印',
        onclick: async () => {
          if (!d) return toast('请先打开 PDF', 'err');
          try {
            pushSnapshot();
            const pages = wmScope.value === 'cur' ? new Set([viewer.currentIndex()]) : null;
            d.bytes = await ops.addWatermark(d.bytes, {
              text: wmText.value || '水印', fontSize: Number(wmSize.value) || 42,
              angle: Number(wmAngle.value) || -35, opacity: Number(wmOpacity.value) || 0.22,
              color: wmColor.value, pages,
            });
            d.dirty = true;
            await reloadDoc(d);
            toast('水印已写入页面', 'ok');
          } catch (e) { toast('写入失败：' + e.message, 'err'); }
        },
      }),
      h('div', { class: 'hr' }),
      h('div', { class: 'fld-label', text: '页眉和页脚（支持 {page} / {total}）' }),
    );
    const hd = h('input', { type: 'text', placeholder: '页眉文字（可留空）' });
    const ft = h('input', { type: 'text', value: '第 {page} 页 / 共 {total} 页', placeholder: '页脚文字' });
    body.append(
      h('label', { class: 'fld' }, '页眉', hd),
      h('label', { class: 'fld' }, '页脚', ft),
      h('button', {
        class: 'btn small', text: '写入页眉页脚',
        onclick: async () => {
          if (!d) return toast('请先打开 PDF', 'err');
          try {
            pushSnapshot();
            d.bytes = await ops.addHeaderFooter(d.bytes, { header: hd.value, footer: ft.value });
            d.dirty = true;
            await reloadDoc(d);
            toast('页眉页脚已写入', 'ok');
          } catch (e) { toast('写入失败：' + e.message, 'err'); }
        },
      }),
      h('div', { class: 'hr' }),
      h('div', { class: 'fld-label', text: '文档背景（置于内容底层，不遮挡文字）' }),
    );
    const bgCol = h('input', { type: 'color', value: '#fff3cd', class: 'color-input' });
    const bgOp = h('input', { type: 'number', value: '0.45', min: '0.05', max: '1', step: '0.05', style: { width: '78px' } });
    body.append(
      h('div', { class: 'row' }, h('label', { class: 'fld' }, '背景色', bgCol), h('label', { class: 'fld' }, '强度', bgOp)),
      h('button', {
        class: 'btn small', text: '写入背景色',
        onclick: async () => {
          if (!d) return toast('请先打开 PDF', 'err');
          try {
            pushSnapshot();
            d.bytes = await ops.addBackground(d.bytes, { color: bgCol.value, opacity: Number(bgOp.value) || 0.45 });
            d.dirty = true;
            await reloadDoc(d);
            toast('背景色已写入底层', 'ok');
          } catch (e) { toast('写入失败：' + e.message, 'err'); }
        },
      }),
      h('div', { class: 'hr' }),
      h('div', { class: 'fld-label', text: '贝茨编号（Bates Numbering）' }),
    );
    const btPrefix = h('input', { type: 'text', value: 'DOC-' });
    const btStart = h('input', { type: 'number', value: '1', min: '0', style: { width: '72px' } });
    const btDigits = h('input', { type: 'number', value: '6', min: '1', max: '12', style: { width: '64px' } });
    const btPos = h('select', { class: 'sel' },
      ...[['bottom-right', '右下角'], ['bottom-center', '底部居中'], ['bottom-left', '左下角'], ['top-right', '右上角'], ['top-center', '顶部居中'], ['top-left', '左上角']]
        .map(([v, l]) => h('option', { value: v, text: l })),
    );
    body.append(
      h('label', { class: 'fld' }, '前缀', btPrefix),
      h('div', { class: 'row' }, h('label', { class: 'fld' }, '起始值', btStart), h('label', { class: 'fld' }, '位数', btDigits)),
      h('label', { class: 'fld' }, '位置', btPos),
      h('button', {
        class: 'btn small', text: '写入贝茨编号',
        onclick: async () => {
          if (!d) return toast('请先打开 PDF', 'err');
          try {
            pushSnapshot();
            d.bytes = await ops.addBatesNumbering(d.bytes, {
              prefix: btPrefix.value, start: Number(btStart.value) || 1,
              digits: Number(btDigits.value) || 6, position: btPos.value,
            });
            d.dirty = true;
            await reloadDoc(d);
            toast('贝茨编号已写入全部页面', 'ok');
          } catch (e) { toast('写入失败：' + e.message, 'err'); }
        },
      }),
    );
  }

  function buildFormsPanel(body, { onCommitNewFields, onClearForm, onExportFormJson, onImportFormJson }) {
    const d = getActive();
    body.append(h('p', { text: '选择字段类型并在页面上拖拽创建标准 AcroForm 表单字段。' }));
    body.append(h('div', { class: 'chips' },
      h('button', { class: 'chip' + (S.tool === 'form_text' ? ' active' : ''), text: '文本字段', onclick: () => setTool('form_text') }),
      h('button', { class: 'chip' + (S.tool === 'form_check' ? ' active' : ''), text: '复选框', onclick: () => setTool('form_check') }),
      h('button', { class: 'chip' + (S.tool === 'form_dropdown' ? ' active' : ''), text: '下拉列表', onclick: () => setTool('form_dropdown') }),
    ));
    const list = d?.newFields || [];
    const sel = list.find((f) => f.id === viewer.selectedId);
    if (sel) {
      const nameInp = h('input', { type: 'text', value: sel.name });
      const defInp = h('input', { type: 'text', value: sel.defaultValue || '' });
      nameInp.addEventListener('change', () => { sel.name = nameInp.value.trim() || sel.name; viewer.renderAnnotations(); });
      defInp.addEventListener('change', () => { sel.defaultValue = defInp.value; });
      body.append(h('div', { class: 'hr' }), h('div', { class: 'fld-label', text: '选中字段属性' }), h('label', { class: 'fld' }, '字段名称', nameInp), h('label', { class: 'fld' }, '默认值', defInp));
      if (sel.fieldType === 'dropdown') {
        const optsTa = h('textarea', { style: { minHeight: '64px' } });
        optsTa.value = sel.options || '选项 1\n选项 2';
        optsTa.addEventListener('change', () => { sel.options = optsTa.value; });
        body.append(h('label', { class: 'fld' }, '下拉选项（每行一个）', optsTa));
      }
      body.append(h('button', { class: 'btn small danger', text: '删除此草稿字段', onclick: () => { d.newFields = d.newFields.filter((x) => x.id !== sel.id); viewer.selectedId = null; viewer.renderAnnotations(); openToolPanel('forms'); } }));
    }
    body.append(h('div', { class: 'hr' }), h('div', { class: 'kv' }, h('span', { text: '待写入新字段' }), h('b', { text: String(list.length) })));
    body.append(h('button', { class: 'btn primary', text: '将新字段写入 PDF', onclick: onCommitNewFields }));
    body.append(h('div', { class: 'hr' }), h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '导出 JSON', onclick: onExportFormJson }),
      h('button', { class: 'btn small', text: '导入 JSON', onclick: onImportFormJson }),
    ));
    body.append(h('button', { class: 'btn small danger', text: '清空已填表单值', onclick: onClearForm }));
  }

  return { selectedTextbox, textStyleOf, applyTextStyle, buildTextPanel, buildObjPanel, buildMeasurePanel, buildStampPanel, buildWatermarkPanel, buildFormsPanel };
}
