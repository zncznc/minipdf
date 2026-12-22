import { $ } from './util.mjs';

/* 预览 canvas 上的墨量：非透明像素数，用来证明「真的画上去了」 */
function canvasInk(cv) {
  if (!cv || !cv.width || !cv.height) return 0;
  const ctx = cv.getContext('2d');
  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 24) n++;
  return n;
}

/* 这张 canvas 的主要颜色（取墨色平均），用来验证「颜色真的换了」 */
function canvasInkColor(cv) {
  if (!cv || !cv.width || !cv.height) return null;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  if (!n) return null;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/** 注册无头自检钩子 window.__minipdfSmoke */
export function registerSmoke({
  P, S, getActive, viewer, ops, loadPdf, getTextContent, renderPageOffscreen,
  openFromBytes, openPath, runSearch, createAnnot, promptNote, undo, redo,
  pushSnapshot, renderSidebar, openToolPanel, setTool, signatureModal, imageRatio,
  doMovePage, rotateSelected, applyTheme,
  modal, setViewMode, openCanvasView, setLayoutMode, comparePdfBytes,
}) {
  window.__minipdfSmoke = async (scene = 'read') => {
    const out = { scene, steps: [] };
    try {
      const active = () => getActive();
      if (scene !== 'welcome' && scene !== 'startup') {
        const res = await fetch('/samples/sample.pdf');
        const buf = new Uint8Array(await res.arrayBuffer());
        const doc = await openFromBytes(buf, { name: 'sample.pdf' });
        if (!doc) throw new Error('open failed: ' + (window.__lastOpenError || 'unknown'));
        out.steps.push('open');
        await new Promise((r) => setTimeout(r, 1200));
      }

      if (scene === 'search') {
        S.sidePanel = 'search';
        S.sideOpen = true;
        $('#sidebar').classList.remove('collapsed');
        await runSearch('render', false);
        out.steps.push('search');
        await new Promise((r) => setTimeout(r, 700));
      } else if (scene === 'comments') {
        S.silentNote = true;
        createAnnot({ page: 1, type: 'highlight', rects: [[72, 640, 520, 655]], color: '#ffe14d', content: '重点：这段说明文字层与命中矩形' });
        createAnnot({ page: 1, type: 'note', rects: [[72, 560, 92, 580]], color: '#ff9f1a', content: '这里应该加一个脚注' });
        createAnnot({ page: 1, type: 'underline', rects: [[72, 470, 470, 483]], color: '#e8453c', content: '' });
        createAnnot({ page: 1, type: 'rect', rects: [[72, 380, 300, 440]], color: '#1473e6', content: '' });
        S.sidePanel = 'comments';
        S.sideOpen = true;
        $('#sidebar').classList.remove('collapsed');
        renderSidebar();
        viewer.renderAnnotations();
        out.steps.push('comments');
        S.silentNote = false;
        await new Promise((r) => setTimeout(r, 500));
      } else if (scene === 'organize') {
        S.organize = true;
        S.sidePanel = 'thumbs';
        S.sideOpen = true;
        $('#sidebar').classList.remove('collapsed');
        S.selectedPages.add(1);
        S.selectedPages.add(2);
        renderSidebar();
        openToolPanel('organize');
        out.steps.push('organize');
        await new Promise((r) => setTimeout(r, 500));
      } else if (scene === 'signature') {
        signatureModal();
        out.steps.push('signature');
        await new Promise((r) => setTimeout(r, 500));
      } else if (scene === 'zoom') {
        viewer.applyScale('custom', 2, { keepAnchor: true });
        out.steps.push('zoom');
        await new Promise((r) => setTimeout(r, 900));
      } else if (scene === 'note-modal') {
        S.tool = 'note';
        const pending = promptNote({ id: 'demo', page: 1, type: 'note', rects: [[72, 560, 92, 580]] });
        await new Promise((r) => setTimeout(r, 320));
        const ta = document.querySelector('.modal textarea');
        out.modalOpen = !!ta;
        if (ta) {
          ta.value = '自动填写：这句话来自自检脚本';
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const ok = Array.from(document.querySelectorAll('.modal-foot .btn')).find((b) => b.classList.contains('primary'));
        if (ok) ok.click();
        await pending;
        await new Promise((r) => setTimeout(r, 200));
        out.noteContent = active().annots.find((a) => a.type === 'note')?.content || null;
        out.steps.push('note');
      } else if (scene === 'select') {
        const spans = Array.from(document.querySelectorAll('.page .textLayer span')).filter((x) => x.textContent.trim().length > 3);
        out.spans = spans.length;
        if (spans.length >= 3) {
          const range = document.createRange();
          range.setStart(spans[2].firstChild, 0);
          range.setEnd(spans[4].firstChild, spans[4].textContent.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          viewer.setTool('highlight');
          const selInfo = window.getSelection();
          out.selText = selInfo.toString().slice(0, 40);
          out.selRects = selInfo.rangeCount ? Array.from(selInfo.getRangeAt(0).getClientRects()).length : -1;
          out.pdfRects = viewer.selectionToPdf();
          viewer.onMouseUp({ target: spans[2] });
          out.selectedAnnots = active().annots.length;
          out.selectedRects = active().annots[0] ? active().annots[0].rects.length : 0;
          await new Promise((r) => setTimeout(r, 400));
          out.annotInPage = !!document.querySelector('.annot.hl');
          out.spanText = spans[2].textContent;
          out.selAgain = window.getSelection().toString();
        }
        out.steps.push('select');
      } else if (scene === 'undo') {
        S.silentNote = true;
        createAnnot({ page: 1, type: 'highlight', rects: [[72, 640, 520, 655]], color: '#ffe14d', content: 'undo' });
        S.silentNote = false;
        out.afterCreate = active().annots.length;
        await undo();
        out.afterUndo = active().annots.length;
        await redo();
        out.afterRedo = active().annots.length;
        out.steps.push('undo');
      } else if (scene === 'multi') {
        const r = await P.readFile('D:/REA/minipdf/build/annotations.pdf');
        await openFromBytes(r.data, { path: r.path, name: r.name });
        await new Promise((r2) => setTimeout(r2, 900));
        out.tabs = document.querySelectorAll('.doc-tab').length;
        out.activeName = active().name;
        out.names = S.docs.map((d) => d.name);
        out.steps.push('multi');
      } else if (scene === 'measure') {
        openToolPanel('measure');
        setTool('measure');
        await new Promise((r) => setTimeout(r, 150));
        const pageEl = document.querySelector('.page');
        const pr = pageEl.getBoundingClientRect();
        const pe = (type, x, y) => new PointerEvent(type, {
          bubbles: true, cancelable: true, clientX: pr.left + x, clientY: pr.top + y,
          pointerId: 1, pointerType: 'mouse', isPrimary: true,
        });
        pageEl.dispatchEvent(pe('pointerdown', 100, 200));
        pageEl.dispatchEvent(pe('pointermove', 280, 200));
        pageEl.dispatchEvent(pe('pointerup', 280, 200));
        await new Promise((r) => setTimeout(r, 200));
        const mAnnot = active().annots.find((a) => a.type === 'measure');
        out.measured = !!mAnnot;
        out.label = mAnnot ? mAnnot.content : null;
        out.badge = document.querySelector('.annot.measure .measure-badge')?.textContent || null;
        out.lastMeasure = S.lastMeasure;
        out.steps.push('measure');
      } else if (scene === 'acrobat-ext') {
        // 1) Circle + Stamp 注释写回
        S.silentNote = true;
        createAnnot({ page: 1, type: 'circle', rects: [[72, 420, 220, 500]], color: '#1473e6', strokeWidth: 4 });
        createAnnot({ page: 1, type: 'stamp', rects: [[260, 420, 396, 467]], color: '#2fb344', content: '已批准', subtext: '2026-12-02' });
        S.silentNote = false;
        const b1 = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {});
        const d1 = await loadPdf(b1);
        const anns1 = await (await d1.pdf.getPage(1)).getAnnotations({ intent: 'display' });
        out.circleSaved = anns1.some((a) => a.subtype === 'Circle');
        const ld1 = await window.PDFLib.PDFDocument.load(b1);
        const xo1 = ld1.getPages()[0].node.Resources()?.lookup(window.PDFLib.PDFName.of('XObject'));
        out.stampXObjects = xo1 ? xo1.keys().length : 0;

        // 2) 水印 + 页眉页脚写入
        const b2 = await ops.addWatermark(active().bytes, { text: '机密', fontSize: 40 });
        const b3 = await ops.addHeaderFooter(b2, { header: 'MiniPDF 测试', footer: '第 {page} 页 / 共 {total} 页' });
        const ld3 = await window.PDFLib.PDFDocument.load(b3);
        const xo3 = ld3.getPages()[0].node.Resources()?.lookup(window.PDFLib.PDFName.of('XObject'));
        out.wmHfXObjects = xo3 ? xo3.keys().length : 0;

        // 3) 页面 CropBox 裁剪
        const origSz = (await ops.pageSizes(active().bytes))[0];
        const b4 = await ops.cropPdfPages(active().bytes, [0], { l: 20, r: 20, t: 30, b: 30 });
        const ld4 = await window.PDFLib.PDFDocument.load(b4);
        const cropBox = ld4.getPages()[0].getCropBox();
        out.cropBox = { orig: [Math.round(origSz.width), Math.round(origSz.height)], cropped: [Math.round(cropBox.width), Math.round(cropBox.height)] };
        out.steps.push('acrobat-ext');
      } else if (scene === 'v2-bugs') {
        // 1) 工具栏 zoomIn 按钮有效
        const z0 = viewer.scale;
        document.querySelector('#toolbar [data-act="zoomIn"]')?.click();
        await new Promise((r) => setTimeout(r, 150));
        out.zoomIncreased = viewer.scale > z0;

        // 2) modal() 点取消返回 null，绝不执行 collect()
        let collectCalled = false;
        const pModal = modal({
          title: '测试', body: document.createElement('div'),
          actions: [{ label: '取消', value: null }, { label: '确定', value: 'ok', primary: true }],
          collect: () => { collectCalled = true; return 'SHOULD_NOT_HAPPEN'; },
        });
        await new Promise((r) => setTimeout(r, 80));
        document.querySelector('.modal-foot .btn')?.click();
        const modalRes = await pModal;
        out.modalCancelNull = modalRes === null && !collectCalled;

        // 3) #annotBar 所有工具图标均不是默认 info 占位
        const barBtns = Array.from(document.querySelectorAll('#annotBar button[data-tool]'));
        out.barToolCount = barBtns.length;
        const infoSvgPath = 'M12 11v6';
        out.barBadIcons = barBtns.filter((b) => b.innerHTML.includes(infoSvgPath)).map((b) => b.dataset.tool);

        // 4) 多行下划线渲染出多个 .ul-seg 子矩形
        S.silentNote = true;
        createAnnot({ page: 1, type: 'underline', rects: [[72, 640, 260, 654], [72, 620, 220, 634]], color: '#e8453c', content: '多行' });
        createAnnot({ page: 1, type: 'highlight', rects: [[72, 580, 260, 594]], color: '#ffe14d', content: '自有高亮' });
        S.silentNote = false;
        viewer.renderAnnotations();
        out.multiUlSegs = document.querySelectorAll('.annot.ul-group .ul-seg').length;

        // 5) 保存后重开：readAnnotNames 识别自有高亮并标 removable: true
        const saved = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {});
        await openFromBytes(saved, { name: 'reopen-v2.pdf' });
        await new Promise((r) => setTimeout(r, 700));
        out.ownRemovable = active().annots.some((a) => a.type === 'highlight' && a.removable === true);
        out.steps.push('v2-bugs');
      } else if (scene === 'v2-ui') {
        // 1) 主页 / 工具中心系统标签切换
        setViewMode('tools');
        await new Promise((r) => setTimeout(r, 150));
        out.toolsViewOn = S.viewMode === 'tools' && !document.querySelector('#toolsCenter').classList.contains('hidden');
        out.tcSections = document.querySelectorAll('#toolsCenter .tc-sec').length;
        out.tcCards = document.querySelectorAll('#toolsCenter .tc-card').length;

        setViewMode('home');
        await new Promise((r) => setTimeout(r, 120));
        out.homeViewOn = S.viewMode === 'home' && !document.querySelector('#welcome').classList.contains('hidden');

        // 2) 切回文档 + 二级工具栏 #subbar
        setViewMode('doc');
        openToolPanel('annotate');
        await new Promise((r) => setTimeout(r, 120));
        out.subbarVisible = !document.querySelector('#subbar').classList.contains('hidden');
        out.subbarBtns = document.querySelectorAll('#subbar .sb-btn').length;

        // 3) 双页对开模式 #pages.spread
        setLayoutMode('spread');
        await new Promise((r) => setTimeout(r, 180));
        out.spreadActive = document.querySelector('#pages').classList.contains('spread');
        setLayoutMode('continuous');

        // 4) 全画布组织页面网格视图
        openCanvasView('organize');
        await new Promise((r) => setTimeout(r, 350));
        out.orgGridCards = document.querySelectorAll('#appCanvas .org-grid .org-card').length;
        out.steps.push('v2-ui');
      } else if (scene === 'v2-features') {
        // 1) 快捷标记 checkmark + cross 写入内容流 XObject
        const bMark = await ops.savePdf(active().bytes, [
          { id: 'm1', page: 1, type: 'checkmark', rects: [[72, 500, 94, 522]], color: '#268e6c' },
          { id: 'm2', page: 1, type: 'cross', rects: [[110, 500, 132, 522]], color: '#d7373f' },
          { id: 'l1', page: 1, type: 'line', rects: [[72, 460, 220, 480]], points: [[72, 470], [220, 470]], color: '#1473e6', strokeWidth: 3 },
        ], {});
        const ldM = await window.PDFLib.PDFDocument.load(bMark);
        const xoM = ldM.getPages()[0].node.Resources()?.lookup(window.PDFLib.PDFName.of('XObject'));
        out.markXObjects = xoM ? xoM.keys().length : 0;
        const dM = await loadPdf(bMark);
        out.lineSaved = (await (await dM.pdf.getPage(1)).getAnnotations({ intent: 'display' })).some((a) => a.subtype === 'Line');

        // 2) 文档底层背景（前置 /Contents）不破坏正文文本量
        const txtBefore = (await getTextContent(active().pdf, 1)).items.map((x) => x.str).join('').length;
        const bBg = await ops.addBackground(active().bytes, { color: '#fff3cd', opacity: 0.45 });
        const dBg = await loadPdf(bBg);
        const txtAfter = (await getTextContent(dBg.pdf, 1)).items.map((x) => x.str).join('').length;
        out.bgTextPreserved = txtBefore === txtAfter && txtAfter > 0;
        const ldBg = await window.PDFLib.PDFDocument.load(bBg);
        out.bgContentsIsArray = ldBg.getPages()[0].node.lookup(window.PDFLib.PDFName.of('Contents')) instanceof window.PDFLib.PDFArray;

        // 3) 贝茨编号
        const bBates = await ops.addBatesNumbering(active().bytes, { prefix: 'CASE-', start: 100, digits: 5 });
        const ldB = await window.PDFLib.PDFDocument.load(bBates);
        const xoB = ldB.getPages()[0].node.Resources()?.lookup(window.PDFLib.PDFName.of('XObject'));
        out.batesXObjects = xoB ? xoB.keys().length : 0;

        // 4) 准备表单 addFormFields 双侧读回
        const bF = await ops.addFormFields(active().bytes, [
          { page: 1, fieldType: 'text', name: 'v2User', defaultValue: 'Alice', rect: [72, 320, 220, 344] },
          { page: 1, fieldType: 'check', name: 'v2Agree', defaultValue: true, rect: [240, 320, 258, 338] },
        ]);
        const ldF = await window.PDFLib.PDFDocument.load(bF);
        out.formTextBack = ldF.getForm().getTextField('v2User').getText();
        out.formCheckBack = ldF.getForm().getCheckBox('v2Agree').isChecked();
        const dF = await loadPdf(bF);
        const wF = await (await dF.pdf.getPage(1)).getAnnotations({ intent: 'display' });
        out.pdfjsFieldNames = wF.filter((a) => a.subtype === 'Widget').map((a) => a.fieldName);

        // 5) 创建空白 PDF + 比较文件 + 文档清理
        const bBlank = await ops.createBlankPdf({ count: 2 });
        const dBlank = await loadPdf(bBlank);
        out.blankPages = dBlank.numPages;

        const cmp = await comparePdfBytes(active().bytes, bBlank);
        out.compareChangedPages = cmp.changedPages.length;

        const bMeta = await ops.setMetadata(active().bytes, { title: 'SecretTitle' });
        const bClean = await ops.sanitizePdf(bMeta, { clearMeta: true, clearAnnots: true });
        const ldC = await window.PDFLib.PDFDocument.load(bClean);
        out.sanitizedTitle = ldC.getTitle() || '';
        out.steps.push('v2-features');
      } else if (scene === 'edit' || scene === 'edit-saved' || scene === 'edit-zoom' || scene === 'edit-clean') {
        const clean = scene === 'edit-clean';
        openToolPanel('annotate');
        const tbBtn = document.querySelector('#annotBar button[data-tool="textbox"]');
        out.barButton = !!tbBtn;
        if (tbBtn) tbBtn.click(); else setTool('textbox');
        await new Promise((r) => setTimeout(r, 150));
        out.toolAfterClick = S.tool;
        const pageEl = document.querySelector('.page');
        const pr = pageEl.getBoundingClientRect();
        const cx = pr.left + 140, cy = pr.top + (clean ? 470 : 200);
        const pe = (type) => new PointerEvent(type, {
          bubbles: true, cancelable: true, clientX: cx, clientY: cy,
          pointerId: 1, pointerType: 'mouse', isPrimary: true,
        });
        pageEl.dispatchEvent(pe('pointerdown'));
        pageEl.dispatchEvent(pe('pointerup'));
        await new Promise((r) => setTimeout(r, 250));
        out.boxCreated = active().annots.filter((a) => a.type === 'textbox').length;
        const box = document.querySelector('.annot.textbox');
        const edit = box && box.querySelector('.tb-edit');
        out.boxInDom = !!box;
        out.editInDom = !!edit;
        out.editingClass = !!document.querySelector('.annot.textbox.editing');
        if (edit) {
          out.focused = document.activeElement === edit;
          out.selectAll = window.getSelection().toString().length;
          edit.textContent = '编辑功能测试：第一行中文，第二行用来验证自动换行与高度增长，第三行再长一点看看会不会被裁掉。';
          edit.dispatchEvent(new Event('input', { bubbles: true }));
          const before = active().annots.filter((a) => a.type === 'textbox').length;
          edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
          out.backspaceKeptBox = active().annots.filter((a) => a.type === 'textbox').length === before;
        }
        const tb = active().annots.find((a) => a.type === 'textbox');
        if (edit) {
          edit.innerHTML = '第一行文字<div>第二行：按回车换行</div><div>第三行</div>';
          edit.dispatchEvent(new Event('input', { bubbles: true }));
        }
        out.multiLine = tb ? tb.content.split('\n').length : 0;
        out.textContent = tb ? tb.content.slice(0, 12) : null;
        out.textRect = tb ? tb.rects[0].map((v) => +v.toFixed(1)) : null;
        out.grewHeight = tb ? +(tb.rects[0][3] - tb.rects[0][1]).toFixed(1) : 0;
        if (edit) {
          edit.blur();
          await new Promise((r) => setTimeout(r, 200));
          out.canvasPixels = canvasInk(document.querySelector('.annot.textbox .tb-canvas'));
          const cv0 = document.querySelector('.annot.textbox .tb-canvas');
          out.canvasWh = cv0 ? [cv0.width, cv0.height] : null;
          out.canvasInkBox = document.querySelector('.annot.textbox') ? 1 : 0;
        }

        if (clean) { out.signRatio = null; }
        const sc = document.createElement('canvas');
        sc.width = 240; sc.height = 80;
        const sctx = sc.getContext('2d');
        sctx.strokeStyle = '#111'; sctx.lineWidth = 5;
        sctx.beginPath(); sctx.moveTo(20, 55); sctx.quadraticCurveTo(90, 10, 220, 45); sctx.stroke();
        if (!clean) {
          S.lastSignature = sc.toDataURL('image/png');
          S.assetRatio = 3;
          setTool('sign');
          pageEl.dispatchEvent(pe('pointerdown'));
          pageEl.dispatchEvent(pe('pointerup'));
          await new Promise((r) => setTimeout(r, 200));
        }
        const sg = active().annots.find((a) => a.type === 'sign');
        out.signRatio = sg ? +((sg.rects[0][2] - sg.rects[0][0]) / (sg.rects[0][3] - sg.rects[0][1])).toFixed(2) : null;

        const ic = document.createElement('canvas');
        ic.width = 400; ic.height = 100;
        const ictx = ic.getContext('2d');
        ictx.fillStyle = '#1473e6'; ictx.fillRect(0, 0, 400, 100);
        S.pendingImage = ic.toDataURL('image/png');
        S.assetRatio = await imageRatio(S.pendingImage);
        setTool('image');
        pageEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: pr.left + 420, clientY: pr.top + 520, pointerId: 3, pointerType: 'mouse', isPrimary: true }));
        pageEl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: pr.left + 420, clientY: pr.top + 520, pointerId: 3, pointerType: 'mouse', isPrimary: true }));
        await new Promise((r) => setTimeout(r, 200));
        const im = active().annots.filter((a) => a.type === 'image').pop();
        out.imageRatio = im ? +((im.rects[0][2] - im.rects[0][0]) / (im.rects[0][3] - im.rects[0][1])).toFixed(2) : null;

        setTool('select');
        await new Promise((r) => setTimeout(r, 120));
        const boxEl = document.querySelector('.annot.textbox');
        if (boxEl) {
          const br = boxEl.getBoundingClientRect();
          const opts2 = {
            bubbles: true, cancelable: true, clientX: br.left + 6, clientY: br.top + 6,
            pointerId: 2, pointerType: 'mouse', isPrimary: true,
          };
          boxEl.dispatchEvent(new PointerEvent('pointerdown', opts2));
          boxEl.dispatchEvent(new PointerEvent('pointerup', opts2));
          out.selected = !!viewer.selectedId && viewer.selectedId === (tb && tb.id);
          out.selectedClass = !!document.querySelector('.annot.textbox.selected');
          out.delBadge = !!document.querySelector('.annot.textbox .del');
        }

        const bytes = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {}, {});
        out.savedBytes = bytes.length;
        const re = await loadPdf(bytes);
        const ld = await window.PDFLib.PDFDocument.load(bytes);
        const res = ld.getPages()[0].node.Resources();
        const xo = res && res.lookup(window.PDFLib.PDFName.of('XObject'));
        out.imageXObjects = xo ? xo.keys().length : 0;
        const shot = await renderPageOffscreen(re.pdf, 1, 2);
        const sctx2 = shot.getContext('2d');
        const pageOne = await re.pdf.getPage(1);
        const vp2 = pageOne.getViewport({ scale: 2 });
        let dark = 0;
        if (tb) {
          const rr = vp2.convertToViewportRectangle(tb.rects[0]);
          const x0 = Math.max(0, Math.floor(Math.min(rr[0], rr[2])));
          const y0 = Math.max(0, Math.floor(Math.min(rr[1], rr[3])));
          const ww = Math.max(1, Math.ceil(Math.abs(rr[2] - rr[0])));
          const hh2 = Math.max(1, Math.ceil(Math.abs(rr[3] - rr[1])));
          const d2 = sctx2.getImageData(x0, y0, ww, hh2).data;
          for (let i = 0; i < d2.length; i += 4) if (d2[i] < 120 && d2[i + 1] < 120 && d2[i + 2] < 120) dark++;
        }
        out.darkPixels = dark;
        if (tb) {
          const wide = tb.rects[0][3] - tb.rects[0][1];
          tb.rects[0][2] = tb.rects[0][0] + 110;
          viewer.renderAnnotations();
          await new Promise((r) => setTimeout(r, 120));
          viewer.syncTextboxHeights();
          out.narrow = { wideHeight: +wide.toFixed(1), narrowHeight: +(tb.rects[0][3] - tb.rects[0][1]).toFixed(1) };
        }
        const countDark = async (bts, rect) => {
          const dd = await loadPdf(bts);
          const shot2 = await renderPageOffscreen(dd.pdf, 1, 2);
          const pg = await dd.pdf.getPage(1);
          const v = pg.getViewport({ scale: 2 });
          const rr = v.convertToViewportRectangle(rect);
          const gx = Math.max(0, Math.floor(Math.min(rr[0], rr[2])));
          const gy = Math.max(0, Math.floor(Math.min(rr[1], rr[3])));
          const gw = Math.max(1, Math.ceil(Math.abs(rr[2] - rr[0])));
          const gh = Math.max(1, Math.ceil(Math.abs(rr[3] - rr[1])));
          const px = shot2.getContext('2d').getImageData(gx, gy, gw, gh).data;
          let n = 0;
          for (let i = 0; i < px.length; i += 4) if (px[i] < 120 && px[i + 1] < 120 && px[i + 2] < 120) n++;
          return n;
        };
        if (tb) {
          out.darkWithErase = await countDark(bytes, tb.rects[0]);
          out.darkNoErase = await countDark(await ops.savePdf(active().bytes, [{ ...tb, erase: false }], {}, {}), tb.rects[0]);
        }
        out.steps.push('edit');
        if (scene === 'edit-saved' || scene === 'edit-zoom' || scene === 'edit-clean') {
          await openFromBytes(bytes, { name: 'edit-saved.pdf' });
          await new Promise((r) => setTimeout(r, 900));
          viewer.goToPage(1, { instant: true });
          await new Promise((r) => setTimeout(r, 600));
          if (scene === 'edit-zoom' || scene === 'edit-clean') {
            viewer.applyScale('custom', 3, { keepAnchor: false });
            await new Promise((r) => setTimeout(r, 1200));
            if (tb) {
              const pp = await active().pdf.getPage(1);
              const vp3 = pp.getViewport({ scale: viewer.scale });
              const q = vp3.convertToViewportRectangle(tb.rects[0]);
              const el0 = viewer.pageEls[0];
              viewer.viewerEl.scrollTop = Math.max(0, el0.offsetTop + Math.min(q[1], q[3]) - 40);
            }
          }
          out.steps.push('edit-saved');
        }
      } else if (scene === 'text-props' || scene === 'text-save') {
        openToolPanel('annotate');
        const tbBtn = document.querySelector('#annotBar button[data-tool="textbox"]');
        if (tbBtn) tbBtn.click(); else setTool('textbox');
        await new Promise((r) => setTimeout(r, 120));
        const pageEl = document.querySelector('.page');
        const pr = pageEl.getBoundingClientRect();
        const at = (x, y, id = 1) => {
          const o = { bubbles: true, cancelable: true, clientX: pr.left + x, clientY: pr.top + y, pointerId: id, pointerType: 'mouse', isPrimary: true };
          pageEl.dispatchEvent(new PointerEvent('pointerdown', o));
          pageEl.dispatchEvent(new PointerEvent('pointerup', o));
        };
        at(150, 200);
        await new Promise((r) => setTimeout(r, 220));
        let box = document.querySelector('.annot.textbox');
        const edit = box && box.querySelector('.tb-edit');
        edit.textContent = '格式测试 Format ABC';
        edit.dispatchEvent(new Event('input', { bubbles: true }));
        edit.blur();
        await new Promise((r) => setTimeout(r, 180));

        const tb = active().annots.find((a) => a.type === 'textbox');
        out.created = !!tb;
        setTool('select');
        await new Promise((r) => setTimeout(r, 100));
        box = document.querySelector('.annot.textbox');
        const br = box.getBoundingClientRect();
        const po = { bubbles: true, cancelable: true, clientX: br.left + 4, clientY: br.top + 4, pointerId: 2, pointerType: 'mouse', isPrimary: true };
        box.dispatchEvent(new PointerEvent('pointerdown', po));
        box.dispatchEvent(new PointerEvent('pointerup', po));
        await new Promise((r) => setTimeout(r, 120));
        out.selected = viewer.selectedId === tb.id;
        openToolPanel('textprops');
        await new Promise((r) => setTimeout(r, 120));

        const panelBody = () => document.querySelector('#toolsGrid .tpbody');
        const inkNow = () => canvasInk(document.querySelector('.annot.textbox .tb-canvas'));
        const colorNow = () => canvasInkColor(document.querySelector('.annot.textbox .tb-canvas'));
        const hNow = () => +(tb.rects[0][3] - tb.rects[0][1]).toFixed(1);
        const numInput = (i) => panelBody().querySelectorAll('input[type="number"]')[i];
        const setNum = async (i, v) => {
          const el = numInput(i);
          el.value = String(v);
          el.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 130));
          return Number(el.value);
        };
        const panelState = () => {
          const b = panelBody();
          return {
            font: b.querySelector('select.sel') ? b.querySelector('select.sel').value : null,
            size: Number(b.querySelectorAll('input[type="number"]')[0].value),
            color: (b.querySelector('input[type="color"]') || {}).value,
            lineSpacing: Number(b.querySelectorAll('input[type="number"]')[1].value),
            active: Array.from(b.querySelectorAll('.chip.active')).map((x) => x.title || x.textContent.trim()),
          };
        };

        out.base = { h: hNow(), ink: inkNow(), color: colorNow(), ...panelState() };

        const fsel = panelBody().querySelector('select.sel');
        fsel.value = 'SimSun';
        fsel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 150));
        out.font = { applied: tb.font, panel: panelState().font };

        out.size = { applied: null, h: 0, ink: 0 };
        await setNum(0, 24);
        out.size.applied = tb.fontSize;
        out.size.h = hNow();
        out.size.ink = inkNow();

        const col = panelBody().querySelector('input[type="color"]');
        col.value = '#e8453c';
        col.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 150));
        out.color = { applied: tb.color, px: colorNow() };

        const clickTitle = async (t) => {
          const b = Array.from(panelBody().querySelectorAll('button')).find((x) => x.title === t);
          if (!b) return false;
          b.click();
          await new Promise((r) => setTimeout(r, 140));
          return true;
        };
        out.glyph = {};
        out.glyph.boldBtn = await clickTitle('加粗');
        out.glyph.italicBtn = await clickTitle('斜体');
        out.glyph.underlineBtn = await clickTitle('下划线');
        out.glyph.state = { bold: tb.bold, italic: tb.italic, underline: tb.underline };
        out.glyph.ink = inkNow();

        await clickTitle('居中');
        out.align = tb.align;
        out.alignInk = inkNow();
        out.lineSpacing = await setNum(1, 2);
        out.lineSpacingH = hNow();

        const probeW = () => {
          const probe = { ...tb, content: 'AVAVAVAV' };
          const lay = ops.textBoxLines(probe, 520);
          return lay.lines.length ? +lay.lines[0].w.toFixed(1) : 0;
        };
        const w0 = probeW();
        out.charSpacing = await setNum(3, 4);
        out.charSpacingW = { before: w0, after: probeW() };
        out.hScale = await setNum(4, 160);
        out.hScaleW = probeW();

        const bullet = Array.from(panelBody().querySelectorAll('button')).find((x) => x.textContent.trim() === '• 项目符号');
        if (bullet) { bullet.click(); await new Promise((r) => setTimeout(r, 140)); }
        out.list = tb.list;
        out.opacity = await setNum(5, 0.45);
        out.finalInk = inkNow();

        const rotBtn = Array.from(panelBody().querySelectorAll('button')).find((x) => (x.title || '').startsWith('旋转'));
        if (rotBtn) { rotBtn.click(); await new Promise((r) => setTimeout(r, 140)); }
        out.rotate = tb.rotate;
        out.rotInk = inkNow();

        const rotBtn2 = () => Array.from(panelBody().querySelectorAll('button')).find((x) => (x.title || '').startsWith('旋转'));
        for (let i = 0; i < 4 && tb.rotate; i++) {
          const b = rotBtn2();
          if (!b) break;
          b.click();
          await new Promise((r) => setTimeout(r, 130));
        }
        out.rotateBack = tb.rotate;
        out.opacityBack = await setNum(5, 1);
        out.finalViewInk = inkNow();

        out.styleSnapshot = {
          font: tb.font, fontSize: tb.fontSize, color: tb.color, bold: tb.bold, italic: tb.italic,
          underline: tb.underline, align: tb.align, lineSpacing: tb.lineSpacing, paraSpacing: tb.paraSpacing,
          charSpacing: tb.charSpacing, hScale: tb.hScale, list: tb.list, opacity: tb.opacity, rotate: tb.rotate,
        };

        if (scene === 'text-save') {
          const bytes = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {}, {});
          out.savedBytes = bytes.length;
          const dd = await loadPdf(bytes);
          const shot = await renderPageOffscreen(dd.pdf, 1, 2);
          const pg = await dd.pdf.getPage(1);
          const v = pg.getViewport({ scale: 2 });
          const rr = v.convertToViewportRectangle(tb.rects[0]);
          const gx = Math.max(0, Math.floor(Math.min(rr[0], rr[2])));
          const gy = Math.max(0, Math.floor(Math.min(rr[1], rr[3])));
          const gw = Math.max(1, Math.ceil(Math.abs(rr[2] - rr[0])));
          const gh = Math.max(1, Math.ceil(Math.abs(rr[3] - rr[1])));
          const px = shot.getContext('2d').getImageData(gx, gy, gw, gh).data;
          let red = 0, dark = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i] > 150 && px[i + 1] < 110 && px[i + 2] < 110) red++;
            if (px[i] < 120 && px[i + 1] < 120 && px[i + 2] < 120) dark++;
          }
          out.savedRed = red;
          out.savedDark = dark;
          await P.writeFile('D:/REA/minipdf/build/text-styled.pdf', bytes);
          out.savedPath = 'D:/REA/minipdf/build/text-styled.pdf';
          const png = ops.textboxToPng(tb, 4);
          const bin = Uint8Array.from(atob(png.split(',')[1]), (c) => c.charCodeAt(0));
          await P.writeFile('D:/REA/minipdf/build/text-styled.png', bin);
          await openFromBytes(bytes, { name: 'text-styled.pdf' });
          await new Promise((r) => setTimeout(r, 900));
          const ld = await window.PDFLib.PDFDocument.load(bytes);
          const res = ld.getPages()[0].node.Resources();
          const xo = res && res.lookup(window.PDFLib.PDFName.of('XObject'));
          out.xobjects = xo ? xo.keys().length : 0;
          out.reopenedPages = active().pages.length;
        }
        out.steps.push('text-props');
      } else if (scene === 'img-props') {
        const ic = document.createElement('canvas');
        ic.width = 400; ic.height = 100;
        const ictx = ic.getContext('2d');
        ictx.fillStyle = '#1473e6';
        ictx.fillRect(0, 0, 400, 100);
        ictx.fillStyle = '#ffe14d';
        ictx.fillRect(0, 0, 80, 100);
        S.pendingImage = ic.toDataURL('image/png');
        S.assetRatio = 4;
        const pageEl = document.querySelector('.page');
        const pr = pageEl.getBoundingClientRect();
        const tap = (x, y, id) => {
          const o = { bubbles: true, cancelable: true, clientX: pr.left + x, clientY: pr.top + y, pointerId: id, pointerType: 'mouse', isPrimary: true };
          pageEl.dispatchEvent(new PointerEvent('pointerdown', o));
          pageEl.dispatchEvent(new PointerEvent('pointerup', o));
        };
        setTool('image');
        tap(200, 300, 1);
        await new Promise((r) => setTimeout(r, 220));
        const im = active().annots.find((a) => a.type === 'image');
        out.placed = !!im;
        out.ratio = im ? +((im.rects[0][2] - im.rects[0][0]) / (im.rects[0][3] - im.rects[0][1])).toFixed(2) : null;

        setTool('select');
        await new Promise((r) => setTimeout(r, 100));
        const imgEl = document.querySelector('.annot.img');
        const ir = imgEl.getBoundingClientRect();
        const opts = { bubbles: true, cancelable: true, clientX: ir.left + 8, clientY: ir.top + 8, pointerId: 2, pointerType: 'mouse', isPrimary: true };
        imgEl.dispatchEvent(new PointerEvent('pointerdown', opts));
        imgEl.dispatchEvent(new PointerEvent('pointerup', opts));
        await new Promise((r) => setTimeout(r, 150));
        out.panel = S.panelTool;
        out.selected = viewer.selectedId === im.id;
        out.delBadge = !!document.querySelector('.annot.img .del');

        const findBtn = (t) => Array.from(document.querySelectorAll('#toolsGrid .tpbody button')).find((x) => (x.title || '').startsWith(t) || x.textContent.trim().startsWith(t));
        const flip = findBtn('水平翻转');
        out.flipBtn = !!flip;
        if (flip) { flip.click(); await new Promise((r) => setTimeout(r, 150)); }
        out.flipH = !!im.flipH;
        out.imgTransform = document.querySelector('.annot.img')?.style.transform || '';

        const rot = findBtn('旋转 90°');
        out.rotBtn = !!rot;
        const w0 = im.rects[0][2] - im.rects[0][0];
        const h0 = im.rects[0][3] - im.rects[0][1];
        if (rot) { rot.click(); await new Promise((r) => setTimeout(r, 180)); }
        out.rotate = im.rotate;
        out.rectSwap = {
          before: [+w0.toFixed(1), +h0.toFixed(1)],
          after: [+(im.rects[0][2] - im.rects[0][0]).toFixed(1), +(im.rects[0][3] - im.rects[0][1]).toFixed(1)],
        };

        // 验证旋转 90° 后的位图尺寸是否真的宽高互换且无缩水留白
        const rotDataUrl = await ops.transformRaster(im.dataUrl, { rotate: im.rotate, flipH: im.flipH, flipV: im.flipV });
        const rotImg = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = rotDataUrl; });
        out.rotatedRasterSize = [rotImg.naturalWidth, rotImg.naturalHeight];

        const cr = await ops.cropRaster(im.dataUrl, { l: 0.25, r: 0.25 });
        out.crop = { ratio: +cr.ratio.toFixed(2), w: cr.w, h: cr.h };
        const img2 = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = cr.dataUrl; });
        const cc = document.createElement('canvas');
        cc.width = img2.naturalWidth; cc.height = img2.naturalHeight;
        const cctx = cc.getContext('2d');
        cctx.drawImage(img2, 0, 0);
        out.cropLeftPx = Array.from(cctx.getImageData(0, 0, 1, 1).data);
        out.cropSize = [img2.naturalWidth, img2.naturalHeight];

        pushSnapshot();
        im.dataUrl = cr.dataUrl;
        im.rects[0][1] = im.rects[0][3] - Math.max(6, (im.rects[0][2] - im.rects[0][0]) / cr.ratio);
        const bytes = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {}, {});
        out.savedBytes = bytes.length;
        const ld = await window.PDFLib.PDFDocument.load(bytes);
        const res = ld.getPages()[0].node.Resources();
        const xo = res && res.lookup(window.PDFLib.PDFName.of('XObject'));
        out.xobjects = xo ? xo.keys().length : 0;
        out.steps.push('img-props');
      } else if (scene === 'savedview') {
        S.silentNote = true;
        createAnnot({ page: 1, type: 'highlight', rects: [[72, 640, 520, 655], [72, 620, 300, 635]], color: '#ffe14d', content: '双行高亮' });
        createAnnot({ page: 1, type: 'underline', rects: [[72, 560, 470, 573]], color: '#e8453c', content: '' });
        createAnnot({ page: 1, type: 'strikeout', rects: [[72, 520, 400, 533]], color: '#111111', content: '' });
        createAnnot({ page: 1, type: 'note', rects: [[470, 600, 490, 620]], color: '#ff9f1a', content: '这是一条中文便签，用来验证 UTF-16 写入' });
        createAnnot({ page: 1, type: 'ink', rects: [[300, 430, 460, 480]], color: '#1473e6', points: [[300, 470], [330, 440], [360, 480], [390, 445], [420, 478], [455, 450]], strokeWidth: 2 });
        createAnnot({ page: 1, type: 'rect', rects: [[72, 360, 300, 410]], color: '#2fb344', content: '' });
        createAnnot({ page: 1, type: 'arrow', rects: [[320, 360, 470, 410]], points: [[320, 370], [470, 405]], color: '#8e5bd8', strokeWidth: 2 });
        S.silentNote = false;
        const b = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {});
        await P.writeFile('D:/REA/minipdf/build/annotations.pdf', b);
        await openFromBytes(b, { name: 'annotations.pdf' });
        viewer.goToPage(1, { instant: true });
        await new Promise((r) => setTimeout(r, 1200));
        const page1 = await active().pdf.getPage(1);
        const list = await page1.getAnnotations({ intent: 'display' });
        out.bakedAnnots = list.filter((a) => ['Highlight', 'Underline', 'StrikeOut', 'Text', 'Ink', 'Square', 'Line'].includes(a.subtype)).map((a) => a.subtype);
        out.contents = list.filter((a) => a.subtype === 'Text').map((a) => (a.contentsObj && a.contentsObj.str) || a.contents);
        out.steps.push('savedview');
      } else if (scene === 'move') {
        await doMovePage(0, 2);
        await new Promise((r) => setTimeout(r, 900));
        const tc = await getTextContent(active().pdf, 1);
        out.page1Text = tc.items.map((i) => i.str).join(' ').slice(0, 60);
        out.steps.push('move');
      } else if (scene === 'redact') {
        const t0 = await getTextContent(active().pdf, 1);
        out.textBefore = t0.items.map((i) => i.str).join('').length;
        const rb = await ops.rasterize(active().bytes, async (n, scale) => renderPageOffscreen(active().pdf, n, scale), {
          dpi: 150, quality: 0.85, affected: new Set([0]), redacts: [{ page: 1, rect: [60, 600, 540, 700] }],
        });
        out.redactedBytes = rb.length;
        const re = await loadPdf(rb);
        out.redactedPages = re.numPages;
        const t1 = await getTextContent(re.pdf, 1);
        out.textAfter = t1.items.map((i) => i.str).join('').length;
        out.steps.push('redact');
      } else if (scene === 'dark') {
        S.theme = 'dark';
        applyTheme();
        await new Promise((r) => setTimeout(r, 500));
        out.steps.push('dark');
      } else if (scene === 'forms') {
        viewer.goToPage(4, { instant: true });
        await new Promise((r) => setTimeout(r, 1200));
        const fields = document.querySelectorAll('.form-layer input, .form-layer select, .form-layer textarea');
        out.formInputs = fields.length;
        if (fields.length) {
          fields[0].value = 'Ada Lovelace';
          fields[0].dispatchEvent(new Event('change'));
          active().fields.fullName = 'Ada Lovelace';
        }
        out.fieldValues = JSON.parse(JSON.stringify(active().fields));
        const fb = await ops.savePdf(active().bytes, [], active().fields, {});
        const fdoc = await loadPdf(fb);
        const fp = await fdoc.pdf.getPage(4);
        const anns = await fp.getAnnotations({ intent: 'display' });
        out.savedFieldValue = (anns.find((a) => a.fieldName === 'fullName') || {}).fieldValue || null;
        out.annotSample = anns.filter((a) => a.subtype === 'Widget').map((a) => ({ f: a.fieldName, v: a.fieldValue, ft: a.fieldType }));
        const ld = await window.PDFLib.PDFDocument.load(fb);
        out.libFieldValue = ld.getForm().getTextField('fullName').getText();
        out.steps.push('forms');
      } else if (scene === 'pageops') {
        const before = active().pages[0].rotate;
        await rotateSelected(90, true);
        await new Promise((r) => setTimeout(r, 600));
        out.rotate = { before, after: active().pages[0].rotate };
        await new Promise((r) => setTimeout(r, 300));
        out.steps.push('pageops');
      } else if (scene === 'menu') {
        const btn = document.querySelector('#menubar .menu-btn');
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 40, clientY: 12 }));
        await new Promise((r) => setTimeout(r, 400));
        out.steps.push('menu');
      } else if (scene === 'edit-panel') {
        openToolPanel('edit');
        setTool('textbox');
        await new Promise((r) => setTimeout(r, 400));
        out.steps.push('edit-panel');
      } else if (scene === 'annotate-panel') {
        openToolPanel('annotate');
        setTool('highlight');
        await new Promise((r) => setTimeout(r, 400));
        out.steps.push('annotate-panel');
      } else if (scene === 'startup') {
        await new Promise((r) => setTimeout(r, 1200));
        out.steps.push('startup');
      } else if (scene === 'welcome') {
        out.steps.push('welcome');
        await new Promise((r) => setTimeout(r, 400));
      } else if (scene === 'io') {
        await openPath('D:/REA/minipdf/samples/sample.pdf', 'sample.pdf');
        await new Promise((r) => setTimeout(r, 900));
        S.silentNote = true;
        createAnnot({ page: 2, type: 'highlight', rects: [[72, 600, 400, 614]], color: '#ffe14d', content: 'io test' });
        S.silentNote = false;
        const outBytes = await ops.savePdf(active().bytes, active().annots.filter((a) => !a.inFile), {});
        const wr = await P.writeFile('D:/REA/minipdf/build/io-saved.pdf', outBytes);
        out.ioWrite = wr;
        const back = await P.readFile('D:/REA/minipdf/build/io-saved.pdf');
        out.ioBack = back && !back.error ? back.data.length : back;
        const re = await loadPdf(back.data);
        out.ioPages = re.numPages;
        out.ioKey = re.fingerprints && re.fingerprints[0];
        out.steps.push('io');
      }

      const d = active();
      out.pages = d ? d.numPages : 0;
      out.debug = (() => {
        const pv = document.querySelector('#viewer');
        const els = document.querySelectorAll('.page');
        const first = els[0];
        const r = first && first.getBoundingClientRect();
        return {
          pageEls: els.length,
          rendered: document.querySelectorAll('.page[data-rendered="1"]').length,
          vw: pv.clientWidth,
          scale: Number(viewer.scale.toFixed(3)),
          firstW: r ? Math.round(r.width) : null,
          annots: d ? d.annots.length : 0,
          annotEls: document.querySelectorAll('.annot').length,
          hits: d ? d.searchHits.length : 0,
          toolCard: document.querySelectorAll('.tool-card').length,
          dirty: d ? d.dirty : null,
          tabDot: !!document.querySelector('.doc-tab .dot'),
          spanSample: (() => { const sp = document.querySelector('.page .textLayer span'); return sp ? { t: sp.textContent.slice(0, 30), len: sp.textContent.length, nodes: sp.childNodes.length } : null; })(),
        };
      })();
      out.libs = { pdfLib: !!window.PDFLib, root: !!$('#pages') };
      const bytes = await ops.savePdf(d ? d.bytes : new Uint8Array(await (await fetch('/samples/sample.pdf')).arrayBuffer()), d ? d.annots.filter((a) => !a.inFile) : [], {});
      out.savedBytes = bytes.length;
      const re = await loadPdf(bytes);
      out.savedPages = re.numPages;
      const p1 = await re.pdf.getPage(1);
      const anns = await p1.getAnnotations({ intent: 'display' });
      out.savedAnnots = anns.filter((a) => ['Highlight', 'Underline', 'StrikeOut', 'Text', 'Square', 'Ink', 'Line'].includes(a.subtype)).length;
      out.ok = true;
    } catch (err) {
      out.ok = false;
      out.error = (err && err.stack) || String(err);
      out.bootErrors = (window.__bootErrors || []).slice(-4);
    }
    return out;
  };
}
