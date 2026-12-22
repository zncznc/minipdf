import { h, clamp, uid } from './util.mjs';
import { getPageViewport, renderPage, renderTextLayer, getWidgets } from './engine.mjs';
import { renderTextBox, textBoxHeight, stampToPng, markToPng, MARK_TYPES } from './ops.mjs';
import { icon } from './icons.mjs';

const SEL_TOOLS = new Set(['highlight', 'underline', 'strikeout']);
const DRAW_TOOLS = new Set([
  'rect', 'circle', 'arrow', 'line', 'ink', 'eraser', 'note', 'freetext', 'textbox',
  'sign', 'image', 'stamp', 'redact', 'measure',
  'checkmark', 'cross', 'circlemark', 'linemark', 'dotmark',
  'form_text', 'form_check', 'form_dropdown',
]);
const COLOR_DEFAULT = '#ffe14d';

export class Viewer {
  constructor(opts) {
    this.viewerEl = opts.viewerEl;
    this.pagesEl = opts.pagesEl;
    this.cb = opts;
    this.doc = null;
    this.scale = 1;
    this.scaleMode = 'fit-width';
    this.fitValue = 0;
    this.viewRotation = 0;
    this.layoutMode = 'continuous'; // single | continuous | spread
    this.tool = 'select';
    this.selectedId = null;
    this.drag = null;
    this.pageEls = [];
    this._renderTokens = new WeakMap();
    this._scrollRaf = 0;
    this._lastPage = 0;

    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
      root: this.viewerEl,
      rootMargin: '700px 0px 700px 0px',
      threshold: 0.01,
    });

    this.viewerEl.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.viewerEl.addEventListener('mouseup', (e) => this.onMouseUp(e));
    this.viewerEl.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.pagesEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.pagesEl.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.pagesEl.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.pagesEl.addEventListener('pointercancel', () => this.cancelDrag());
    this.viewerEl.addEventListener('keydown', (e) => {
      const t = e.target;
      // 正在文本框里打字 / 表单里输入时，Delete、方向键都不能当作"操作注释"
      const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
      if (e.key === 'Escape') {
        this.cb.onEscape?.();
        if (typing && t.blur) t.blur();
        return;
      }
      if (typing) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
        e.preventDefault();
        this.cb.onDeleteAnnot?.(this.selectedId);
        return;
      }
      if (this.selectedId && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
        this.nudge(this.selectedId, dx, dy);
      }
    });
    window.addEventListener('resize', () => {
      clearTimeout(this._resizeT);
      this._resizeT = setTimeout(() => this.applyScale(this.scaleMode, this.fitValue, { keepAnchor: true }), 120);
    });

    // 面板展开/收起会改变可视宽度，适合宽度/页面需要跟着重算
    this._lastW = 0;
    this._ro = new ResizeObserver(() => {
      const w = this.viewerEl.clientWidth;
      if (!this.doc || Math.abs(w - this._lastW) < 8) return;
      this._lastW = w;
      if (this.scaleMode !== 'custom') this.applyScale(this.scaleMode, 0, { keepAnchor: true });
    });
    this._ro.observe(this.viewerEl);
  }

  /* ── 文档 ─────────────────────────────────────────────── */
  setDoc(doc, { restore = true } = {}) {
    this.observer.disconnect();
    this.doc = doc;
    this.viewRotation = doc.ui?.rotation || 0;
    this.selectedId = null;
    this.scaleMode = doc.ui?.scaleMode || 'fit-width';
    this.fitValue = doc.ui?.scale || 0;
    this.build(restore ? doc.ui : null);
  }

  clear() {
    this.observer.disconnect();
    this.pagesEl.replaceChildren();
    this.pageEls = [];
    this.doc = null;
  }

  pageCount() {
    return this.doc ? this.doc.numPages : 0;
  }

  rotatedSize(page, rotation, scale = 1) {
    const r = (((page.rotate || 0) + rotation) % 360 + 360) % 360;
    const swap = r === 90 || r === 270;
    const w = (swap ? page.h : page.w) * scale;
    const hh = (swap ? page.w : page.h) * scale;
    return { w, h: hh };
  }

  computeFitScale(mode) {
    if (!this.doc) return 1;
    const isSpread = this.layoutMode === 'spread';
    const availW = Math.max(240, this.viewerEl.clientWidth - (isSpread ? 72 : 58));
    const availH = Math.max(240, this.viewerEl.clientHeight - 52);
    if (mode === 'fit-page') {
      const p = this.doc.pages[this.currentIndex()] || this.doc.pages[0];
      const s1 = this.rotatedSize(p, this.viewRotation, 1);
      const pw = isSpread ? s1.w * 2 : s1.w;
      return Math.min(availW / pw, availH / s1.h);
    }
    let maxW = 0;
    for (const p of this.doc.pages) maxW = Math.max(maxW, this.rotatedSize(p, this.viewRotation, 1).w);
    return availW / Math.max(1, isSpread ? maxW * 2 : maxW);
  }

  setLayoutMode(mode) {
    this.layoutMode = ['single', 'continuous', 'spread'].includes(mode) ? mode : 'continuous';
    this.pagesEl.classList.toggle('spread', this.layoutMode === 'spread');
    this.pagesEl.classList.toggle('single', this.layoutMode === 'single');
    this.applyPageVisibility(this.currentIndex());
    if (this.doc) this.applyScale(this.scaleMode, this.fitValue, { keepAnchor: true });
  }

  applyPageVisibility(activeIdx) {
    const isSingle = this.layoutMode === 'single';
    this.pageEls.forEach((p, i) => {
      p.style.display = isSingle && i !== activeIdx ? 'none' : '';
    });
  }

  resolveScale() {
    if (this.scaleMode === 'fit-width') return this.computeFitScale('fit-width');
    if (this.scaleMode === 'fit-page') return this.computeFitScale('fit-page');
    return this.fitValue || 1;
  }

  build(ui) {
    const doc = this.doc;
    this.pagesEl.replaceChildren();
    this.pageEls = [];
    if (!doc) return;
    this.scale = this.resolveScale();

    for (let i = 0; i < doc.numPages; i++) {
      const size = this.rotatedSize(doc.pages[i], this.viewRotation, this.scale);
      const el = h('div', { class: 'page', dataset: { page: String(i) } });
      el.style.width = Math.round(size.w) + 'px';
      el.style.height = Math.round(size.h) + 'px';
      el.append(
        h('div', { class: 'ph', text: `第 ${i + 1} 页` }),
        h('canvas'),
        h('div', { class: 'textLayer' }),
        h('div', { class: 'annot-layer' }),
        h('div', { class: 'search-hits' }),
        h('div', { class: 'form-layer' }),
        h('div', { class: 'page-no', text: String(i + 1) }),
      );
      this.pagesEl.append(el);
      this.pageEls.push(el);
      this.observer.observe(el);
    }
    if (this.scaleMode !== 'custom') {
      const settled = this.resolveScale();
      if (Math.abs(settled - this.scale) > 0.005) {
        this.scale = settled;
        for (let i = 0; i < this.pageEls.length; i++) {
          const size = this.rotatedSize(doc.pages[i], this.viewRotation, this.scale);
          this.pageEls[i].style.width = Math.round(size.w) + 'px';
          this.pageEls[i].style.height = Math.round(size.h) + 'px';
        }
      }
    }
    this._lastW = this.viewerEl.clientWidth;
    this.applyToolClass();
    this.pagesEl.classList.toggle('spread', this.layoutMode === 'spread');
    this.pagesEl.classList.toggle('single', this.layoutMode === 'single');
    this.applyPageVisibility(ui?.pageIndex || 0);
    this.cb.onZoom?.(this.scale, this.scaleMode);

    if (ui && ui.pageIndex > 0) {
      requestAnimationFrame(() => this.goToPage(ui.pageIndex + 1, { instant: true }));
    }
    const kickoff = () => {
      if (this.doc !== doc) return;
      this.updateCurrentPage(true);
      this.renderVisible();
      this.renderAnnotations();
      this.renderSearchHits();
    };
    setTimeout(kickoff, 0);
    requestAnimationFrame(kickoff);
  }

  async applyScale(mode, value, { keepAnchor = false } = {}) {
    if (!this.doc) return;
    const anchor = keepAnchor ? this.anchor() : null;
    this.scaleMode = mode;
    if (mode === 'custom') this.fitValue = clamp(value, 0.1, 8);
    this.scale = this.resolveScale();
    if (this.doc.ui) {
      this.doc.ui.scaleMode = mode;
      this.doc.ui.scale = mode === 'custom' ? this.fitValue : this.scale;
    }
    for (let i = 0; i < this.pageEls.length; i++) {
      const el = this.pageEls[i];
      const size = this.rotatedSize(this.doc.pages[i], this.viewRotation, this.scale);
      el.style.width = Math.round(size.w) + 'px';
      el.style.height = Math.round(size.h) + 'px';
      el.dataset.rendered = '';
      el.dataset.key = '';
      el.classList.remove('loaded');
      // 旧画布按新宽度拉伸，等重绘完成
    }
    this.renderAnnotations();
    this.renderSearchHits();
    this.cb.onZoom?.(this.scale, this.scaleMode);
    this.renderVisible();
    if (anchor) this.restoreAnchor(anchor);
  }

  zoomBy(factor) {
    const next = clamp(this.scale * factor, 0.1, 8);
    this.applyScale('custom', next, { keepAnchor: true });
  }

  rotate(delta) {
    this.viewRotation = ((this.viewRotation + delta) % 360 + 360) % 360;
    if (this.doc.ui) this.doc.ui.rotation = this.viewRotation;
    this.selectedId = null;
    this.build({ pageIndex: this.currentIndex() });
  }

  /* ── 渲染 ─────────────────────────────────────────────── */
  onIntersect(entries) {
    for (const e of entries) {
      if (e.isIntersecting) this.renderPageEl(e.target);
    }
    this.maybeUnload();
  }

  renderVisible() {
    const vr = this.viewerEl.getBoundingClientRect();
    for (const el of this.pageEls) {
      const r = el.getBoundingClientRect();
      if (r.bottom > vr.top - 700 && r.top < vr.bottom + 700) this.renderPageEl(el);
    }
  }

  async renderPageEl(el) {
    if (!this.doc || !el) return;
    const idx = Number(el.dataset.page);
    const key = `${this.scale.toFixed(4)}:${this.viewRotation}`;
    if (el.dataset.rendered === '1' && el.dataset.key === key) return;
    if (el._rendering) {
      el._rerender = true;
      return;
    }
    el._rendering = true;
    const token = (this._renderTokens.get(el) || 0) + 1;
    this._renderTokens.set(el, token);

    const n = idx + 1;
    try {
      if (el._task) {
        try { el._task.cancel(); } catch { /* 已结束 */ }
        el._task = null;
      }
      const vp = await getPageViewport(this.doc.pdf, n, this.scale, this.viewRotation);
      if (this._renderTokens.get(el) !== token) return;

      const canvas = el.querySelector('canvas');
      const textLayer = el.querySelector('.textLayer');
      const task = await renderPage(this.doc.pdf, n, canvas, vp, window.devicePixelRatio || 1);
      el._task = task;
      await task.promise;
      el._task = null;
      if (this._renderTokens.get(el) !== token) return;

      el.dataset.rendered = '1';
      el.dataset.token = String(token);
      el.dataset.key = key;
      el.classList.add('loaded');
      el._vp = vp;

      try {
        await renderTextLayer(this.doc.pdf, n, textLayer, vp);
      } catch (err) {
        console.warn('text layer failed', n, err && err.message);
      }

      this.renderAnnotationsFor(idx);
      this.renderSearchHitsFor(idx);
      this.buildFormLayer(idx, vp);
    } catch (err) {
      if (err && err.name !== 'RenderingCancelledException') console.warn('render failed', n, err && err.message);
    } finally {
      el._rendering = false;
      if (el._rerender) {
        el._rerender = false;
        setTimeout(() => this.renderPageEl(el), 0);
      }
    }
  }

  maybeUnload() {
    if (!this.doc) return;
    const cur = this.currentIndex();
    for (let i = 0; i < this.pageEls.length; i++) {
      if (Math.abs(i - cur) <= 4) continue;
      const el = this.pageEls[i];
      if (el.dataset.rendered !== '1') continue;
      el.dataset.rendered = '';
      el.classList.remove('loaded');
      const c = el.querySelector('canvas');
      c.width = 0;
      c.height = 0;
      el.querySelector('.textLayer').replaceChildren();
      el.querySelector('.form-layer').replaceChildren();
    }
  }

  /* ── 滚动 / 页码 ───────────────────────────────────────── */
  currentIndex() {
    if (!this.doc) return 0;
    const top = this.viewerEl.scrollTop + this.viewerEl.clientHeight * 0.32;
    let idx = 0;
    for (let i = 0; i < this.pageEls.length; i++) {
      const el = this.pageEls[i];
      if (el.offsetTop <= top) idx = i;
      else break;
    }
    return idx;
  }

  updateCurrentPage(force = false) {
    if (!this.doc) return;
    const idx = this.currentIndex();
    if (idx === this._lastPage && !force) return;
    this._lastPage = idx;
    this.pageEls.forEach((el, i) => el.classList.toggle('active', i === idx));
    if (this.doc.ui) this.doc.ui.pageIndex = idx;
    this.cb.onPageChange?.(idx + 1, this.doc.numPages);
  }

  onScroll() {
    if (this._scrollRaf) return;
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = 0;
      this.updateCurrentPage();
    });
  }

  goToPage(n, { instant = false } = {}) {
    if (!this.doc) return;
    const idx = clamp((n | 0) - 1, 0, this.doc.numPages - 1);
    const el = this.pageEls[idx];
    if (!el) return;
    this.applyPageVisibility(idx);
    this.viewerEl.scrollTo({ top: this.layoutMode === 'single' ? 0 : Math.max(0, el.offsetTop - 18), behavior: instant ? 'auto' : 'smooth' });
    this.pageEls.forEach((p, i) => p.classList.toggle('active', i === idx));
    if (this.doc.ui) this.doc.ui.pageIndex = idx;
    this._lastPage = idx;
    this.cb.onPageChange?.(idx + 1, this.doc.numPages);
    setTimeout(() => this.renderPageEl(el), 60);
  }

  async scrollToRect(pageNum, rect) {
    this.goToPage(pageNum, { instant: true });
    const el = this.pageEls[pageNum - 1];
    if (!el) return;
    await new Promise((r) => setTimeout(r, 30));
    this.renderPageEl(el);
    const vp = el._vp || await getPageViewport(this.doc.pdf, pageNum, this.scale, this.viewRotation);
    const r = vp.convertToViewportRectangle(rect);
    const top = el.offsetTop + Math.min(r[1], r[3]) - this.viewerEl.clientHeight * 0.35;
    this.viewerEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  anchor() {
    const idx = this.currentIndex();
    const el = this.pageEls[idx];
    if (!el) return null;
    return { idx, offset: this.viewerEl.scrollTop - el.offsetTop, ratio: this.viewerEl.scrollTop / Math.max(1, this.viewerEl.scrollHeight) };
  }

  restoreAnchor(a) {
    const el = this.pageEls[a.idx];
    if (!el) return;
    this.viewerEl.scrollTop = Math.max(0, el.offsetTop + a.offset * (this.scale / (a.scale || this.scale)));
  }

  /* ── 工具 / 选择 ───────────────────────────────────────── */
  setTool(tool) {
    this.tool = tool;
    this.selectedId = null;
    this.applyToolClass();
    this.renderAnnotations();
  }

  applyToolClass() {
    const b = document.body.classList;
    b.remove('tool-select', 'tool-annot', 'tool-hand', 'tool-draw', 'tool-text');
    if (this.tool === 'hand') b.add('tool-hand');
    else if (DRAW_TOOLS.has(this.tool)) b.add('tool-draw');
    else if (SEL_TOOLS.has(this.tool)) b.add('tool-annot');
    else b.add('tool-select');
  }

  onMouseDown(e) {
    if (this.tool !== 'hand') return;
    this.pan = { x: e.clientX, y: e.clientY, top: this.viewerEl.scrollTop, left: this.viewerEl.scrollLeft };
    this.viewerEl.classList.add('panning');
    const move = (ev) => {
      if (!this.pan) return;
      this.viewerEl.scrollTop = this.pan.top - (ev.clientY - this.pan.y);
      this.viewerEl.scrollLeft = this.pan.left - (ev.clientX - this.pan.x);
    };
    const up = () => {
      this.pan = null;
      this.viewerEl.classList.remove('panning');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    e.preventDefault();
  }

  onMouseUp(e) {
    if (this.tool === 'select' && !e.target.closest('.annot')) {
      if (this.selectedId) {
        this.selectedId = null;
        this.applySelection();
      }
    }
    if (!SEL_TOOLS.has(this.tool)) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const items = this.selectionToPdf();
    if (!items.length) return;
    this.cb.onMarkup?.(this.tool, items);
    sel.removeAllRanges();
  }

  selectionToPdf() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return [];
    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    const out = [];
    for (let i = 0; i < this.pageEls.length; i++) {
      const el = this.pageEls[i];
      const pr = el.getBoundingClientRect();
      if (pr.bottom < Math.min(...rects.map((r) => r.top)) - 2000) continue;
      const local = [];
      for (const r of rects) {
        if (r.bottom < pr.top - 1 || r.top > pr.bottom + 1) continue;
        if (r.right < pr.left - 1 || r.left > pr.right + 1) continue;
        const x1 = clamp(r.left - pr.left, 0, pr.width);
        const x2 = clamp(r.right - pr.left, 0, pr.width);
        const y1 = clamp(r.top - pr.top, 0, pr.height);
        const y2 = clamp(r.bottom - pr.top, 0, pr.height);
        if (x2 - x1 < 1 || y2 - y1 < 1) continue;
        const vp = el._vp;
        if (!vp) continue;
        const a = vp.convertToPdfPoint(x1, y1);
        const b = vp.convertToPdfPoint(x2, y2);
        local.push([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      }
      if (local.length) out.push({ page: i + 1, rects: mergeRects(local) });
    }
    return out;
  }

  /* 只改选中样式，不重建 DOM —— 否则文本框会在点击瞬间失焦，压根没法输入 */
  applySelection() {
    const all = this.pagesEl.querySelectorAll('.annot');
    for (const el of all) {
      const on = el.dataset.id === this.selectedId;
      el.classList.toggle('selected', on);
      let del = null;
      for (const child of el.children) if (child.classList.contains('del')) del = child;
      if (on && !del) {
        el.append(h('button', {
          class: 'del', html: icon('close', 10), title: '删除 (Delete)',
          onclick: (ev) => { ev.stopPropagation(); this.cb.onDeleteAnnot?.(el.dataset.id); },
        }));
      } else if (!on && del) {
        del.remove();
      }
    }
  }

  /* 改字号/宽度/行距后重新量一遍文本框高度，避免保存时被裁 */
  syncTextboxHeights() {
    if (!this.doc) return;
    let changed = false;
    for (const el of this.pagesEl.querySelectorAll('.annot.textbox')) {
      const pageEl = el.closest('.page');
      const vp = pageEl && pageEl._vp;
      const a = this.doc.annots.find((x) => x.id === el.dataset.id);
      if (!a || !vp) continue;
      const wPt = Math.max(8, a.rects[0][2] - a.rects[0][0]);
      const hpt = Math.max(8, textBoxHeight(a, wPt));
      if (Math.abs(hpt - (a.rects[0][3] - a.rects[0][1])) > 0.5) {
        a.rects[0][1] = a.rects[0][3] - hpt;
        changed = true;
      }
      this.placeTextbox(el, a, vp);
      this.paintTextbox(el);
    }
    if (changed) this.cb.onAnnotChanged?.();
  }

  /* 按 PDF 矩形重新摆 DOM，并把内容画到 canvas 上 */
  placeTextbox(el, a, vp) {
    const r = a.rects[0];
    const vx = Math.min(r[0], r[2]);
    const vyTop = Math.max(r[1], r[3]);
    const q = vp.convertToViewportPoint(vx, vyTop);
    el.style.left = q[0] + 'px';
    el.style.top = q[1] + 'px';
    el.style.width = Math.max(20, (Math.max(r[0], r[2]) - vx) * vp.scale) + 'px';
    el.style.height = Math.max(10, (vyTop - Math.min(r[1], r[3])) * vp.scale) + 'px';
  }

  paintTextbox(el) {
    const a = el._a || this.doc?.annots.find((x) => x.id === el.dataset.id);
    const vp = el._vp || el.closest('.page')?._vp;
    if (!a || !vp) return;
    const wPt = Math.max(8, a.rects[0][2] - a.rects[0][0]);
    const hPt = Math.max(8, a.rects[0][3] - a.rects[0][1]);
    const scale = Math.max(2, vp.scale * Math.min(2, window.devicePixelRatio || 1));
    const c = renderTextBox(a, wPt, hPt, scale);
    const cv = el.querySelector('.tb-canvas');
    if (!cv) return;
    cv.width = c.width;
    cv.height = c.height;
    cv.style.width = wPt * vp.scale + 'px';
    cv.style.height = hPt * vp.scale + 'px';
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(c, 0, 0);
    el.style.background = a.erase ? '#ffffff' : 'transparent';
  }

  /* 所有文本框重画（改属性后调用） */
  repaintTextBoxes() {
    for (const el of this.pagesEl.querySelectorAll('.annot.textbox')) {
      const a = this.doc?.annots.find((x) => x.id === el.dataset.id);
      const vp = el.closest('.page')?._vp;
      if (!a || !vp) continue;
      el._a = a;
      el._vp = vp;
      this.placeTextbox(el, a, vp);
      this.paintTextbox(el);
      if (el.classList.contains('editing')) this.styleEditLayer(el, a, vp);
    }
  }

  /* 输入层的样式要和 canvas 用同一套参数，边打字边改格式才不跳 */
  styleEditLayer(el, a, vp) {
    const edit = el.querySelector('.tb-edit');
    if (!edit || !vp) return;
    const px = (v) => v * vp.scale;
    edit.style.fontFamily = `"${a.font || 'Microsoft YaHei'}", "Microsoft YaHei", "Segoe UI", sans-serif`;
    edit.style.fontSize = px((a.fontSize || 12) * (a.script === 'sup' || a.script === 'sub' ? 0.62 : 1)) + 'px';
    edit.style.fontWeight = a.bold ? '700' : '400';
    edit.style.fontStyle = a.italic ? 'italic' : 'normal';
    edit.style.textDecoration = a.underline ? 'underline' : 'none';
    edit.style.textAlign = a.align === 'justify' ? 'justify' : (a.align || 'left');
    edit.style.lineHeight = String(a.lineSpacing || 1.32);
    edit.style.letterSpacing = a.charSpacing ? px(a.charSpacing) + 'px' : '0';
    edit.style.color = a.color || '#111111';
    edit.style.padding = px(2) + 'px';
    edit.style.opacity = String(a.opacity == null ? 1 : a.opacity);
    edit.style.transform = (a.rotate || a.flipH || a.flipV)
      ? [a.flipH ? 'scaleX(-1)' : '', a.flipV ? 'scaleY(-1)' : '', a.rotate ? `rotate(${Math.round(a.rotate)}deg)` : ''].filter(Boolean).join(' ')
      : '';
  }

  /* 进入输入状态：显示可编辑层，先套上字体样式，再放光标 */
  enterTextEdit(el, selectAll = false) {
    const a = this.doc?.annots.find((x) => x.id === el.dataset.id);
    const vp = el.closest('.page')?._vp;
    if (!a || !vp) return;
    const edit = el.querySelector('.tb-edit');
    if (!edit) return;
    this.styleEditLayer(el, a, vp);
    el.classList.add('editing');
    edit.focus();
    if (selectAll) {
      const r = document.createRange();
      r.selectNodeContents(edit);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }

  /* 图片/签名的翻转、旋转用 CSS 预览，保存时用同一套参数烘进位图 */
  rasterTransform(a) {
    const t = [];
    if (a.flipH) t.push('scaleX(-1)');
    if (a.flipV) t.push('scaleY(-1)');
    if (a.rotate) t.push(`rotate(${Math.round(a.rotate)}deg)`);
    return t.length ? t.join(' ') : 'none';
  }

  /* ── 绘制 ─────────────────────────────────────────────── */
  pageAt(target) {    const el = target.closest ? target.closest('.page') : null;
    return el ? { el, idx: Number(el.dataset.page) } : null;
  }

  localPoint(el, clientX, clientY) {
    const pr = el.getBoundingClientRect();
    return { x: clientX - pr.left, y: clientY - pr.top };
  }

  toPdf(el, x, y) {
    const vp = el._vp;
    if (!vp) return [0, 0];
    return vp.convertToPdfPoint(x, y);
  }

  onPointerDown(e) {
    const hit = this.pageAt(e.target);
    if (!hit) return;
    if (this.tool === 'select') {
      const annotEl = e.target.closest('.annot');
      if (annotEl) {
        if (this.selectedId !== annotEl.dataset.id) {
          this.selectedId = annotEl.dataset.id;
          this.applySelection();
          this.cb.onSelect?.(this.selectedId);
        }
        // 文本框 / 便签 / 图片都能拖动；单击文本框同时把光标放进去，不用再点第二下
        this.startAnnotMove(e, annotEl);
        if (annotEl.dataset.type === 'textbox') this.enterTextEdit(annotEl);
        return;
      }
      return;
    }
    if (this.tool === 'eraser') {
      const targetInk = e.target.closest('.annot.ink');
      if (targetInk && targetInk.dataset.id) {
        e.preventDefault();
        this.cb.onDeleteAnnot?.(targetInk.dataset.id);
      }
      this.drag = { kind: 'erase', pageEl: hit.el };
      return;
    }
    if (!DRAW_TOOLS.has(this.tool)) return;
    if (!hit.el._vp) return;
    e.preventDefault();
    const p = this.localPoint(hit.el, e.clientX, e.clientY);
    const pdfPt = this.toPdf(hit.el, p.x, p.y);
    this.startDraw(hit, p, pdfPt, e);
  }

  onPointerMove(e) {
    if (!this.drag) return;
    const d = this.drag;
    if (d.kind === 'erase') {
      const hitEl = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.annot.ink');
      if (hitEl && hitEl.dataset.id) this.cb.onDeleteAnnot?.(hitEl.dataset.id);
      return;
    }
    if (d.kind === 'annot-move') {
      const px = e.clientX - d.startX;
      const py = e.clientY - d.startY;
      d.el.style.transform = `translate(${px}px, ${py}px)`;
      d.px = px;
      d.py = py;
      return;
    }
    const p = this.localPoint(d.pageEl, e.clientX, e.clientY);
    d.cur = p;
    this.updatePreview(d, p);
  }

  onPointerUp(e) {
    if (!this.drag) return;
    const d = this.drag;
    this.drag = null;
    if (d.kind === 'erase') return;
    if (d.kind === 'annot-move') {
      this.finishAnnotMove(d);
      return;
    }
    d.preview?.remove();
    const p = this.localPoint(d.pageEl, e.clientX, e.clientY);
    this.finishDraw(d, p, e);
  }

  cancelDrag() {
    if (!this.drag) return;
    this.drag.preview?.remove();
    if (this.drag.previewEl) this.drag.previewEl.style.transform = '';
    this.drag = null;
  }

  startDraw(hit, p, pdfPt, e) {
    const tool = this.tool;
    const page = hit.idx + 1;
    const pageInfo = this.doc.pages[hit.idx];
    const base = { page, color: this.cb.getColor?.() || COLOR_DEFAULT, author: '我', ts: Date.now() };

    if (tool === 'note' || tool === 'freetext' || tool === 'textbox' || tool === 'sign' || tool === 'image' || tool === 'stamp' || MARK_TYPES.has(tool)) {
      const isText = tool === 'textbox' || tool === 'freetext';
      const isMark = MARK_TYPES.has(tool);
      const st = isText ? (this.cb.getTextStyle?.() || {}) : null;
      const fsPt = (st && st.fontSize) || this.cb.getFontSize?.() || 12;
      // 图片/签名按原始宽高比放，不然手写字会被拉扁
      const ratio = isText ? null : (this.cb.getAssetRatio?.() || 2.6);
      const stamp = tool === 'stamp' ? (this.cb.getStamp?.() || { label: '已批准', color: '#d7373f', withDate: true }) : null;
      const wPt = tool === 'note' ? 18 : isMark ? 22 : isText ? 190 : tool === 'stamp' ? 136 : 132;
      const hPt = tool === 'note' ? 18 : isMark ? 22 : isText ? Math.max(18, fsPt * 1.7) : tool === 'stamp' ? (stamp.withDate ? 47 : 37) : Math.max(10, wPt / ratio);
      // 别让框跑到页面外面去
      const pw = pageInfo?.w || 612;
      const ph = pageInfo?.h || 792;
      const x1 = clamp(pdfPt[0], 2, Math.max(2, pw - 24));
      const y2 = clamp(pdfPt[1], 8, ph - 4);
      const x2 = Math.min(x1 + wPt, pw - 4);
      const y1 = Math.max(2, y2 - hPt);
      const today = new Date().toISOString().slice(0, 10);
      const partial = {
        ...base,
        type: isText ? 'textbox' : tool,
        color: stamp ? stamp.color : isMark ? (this.cb.getColor?.() || '#111111') : base.color,
        rects: [[x1, y1, x2, y2]],
        content: stamp ? stamp.label : '',
        subtext: stamp && stamp.withDate ? today : '',
        erase: isText ? this.cb.getErase?.() !== false : false,
        dataUrl: tool === 'sign' ? this.cb.getSignature?.() : tool === 'image' ? this.cb.getImage?.() : null,
        redact: false,
      };
      if (isText) {
        delete partial.color;
        partial.fontSize = fsPt;
      } else {
        partial.fontSize = this.cb.getFontSize?.() || 12;
      }
      this.cb.onCreateAnnot?.(partial);
      if (!isText && !this.cb.isSticky?.()) this.cb.onDrawDone?.(tool);
      return;
    }

    const preview = document.createElement('div');
    preview.className = 'draw-preview';
    preview.style.cssText = `position:absolute;left:${p.x}px;top:${p.y}px;pointer-events:none;z-index:9;${tool === 'redact' ? 'background:rgba(215,55,63,.35);border:1px solid #d7373f;' : 'border:1.5px dashed #1473e6;'}`;
    hit.el.append(preview);

    this.drag = {
      kind: 'draw', tool, pageEl: hit.el, idx: hit.idx, start: p, cur: p, startPt: pdfPt,
      color: base.color, preview, pageInfo, page,
    };
    if (tool === 'ink' || tool === 'measure') {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'ink-preview');
      svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:9';
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', tool === 'measure' ? '#1473e6' : base.color);
      path.setAttribute('stroke-width', tool === 'measure' ? '1.5' : '2');
      if (tool === 'measure') path.setAttribute('stroke-dasharray', '4 3');
      svg.append(path);
      hit.el.append(svg);
      preview.remove();
      this.drag.svg = svg;
      this.drag.path = path;
      this.drag.points = [p];
      if (tool === 'measure') {
        const badge = h('div', { class: 'measure-badge', text: '0.0 ' + (this.cb.getMeasureUnit?.() || 'mm') });
        badge.style.left = p.x + 'px';
        badge.style.top = (p.y - 22) + 'px';
        hit.el.append(badge);
        this.drag.badge = badge;
      }
    }
  }

  updatePreview(d, p) {
    if (d.tool === 'ink') {
      d.points.push(p);
      const dpath = d.points.map((pt, i) => (i ? 'L' : 'M') + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1)).join(' ');
      d.path.setAttribute('d', dpath);
      return;
    }
    if (d.tool === 'measure') {
      d.path.setAttribute('d', `M${d.start.x.toFixed(1)} ${d.start.y.toFixed(1)} L${p.x.toFixed(1)} ${p.y.toFixed(1)}`);
      const a = d.startPt;
      const b = this.toPdf(d.pageEl, p.x, p.y);
      const unit = this.cb.getMeasureUnit?.() || 'mm';
      const m = calcMeasure(a, b, unit);
      if (d.badge) {
        d.badge.textContent = m.label;
        d.badge.style.left = ((d.start.x + p.x) / 2) + 'px';
        d.badge.style.top = ((d.start.y + p.y) / 2 - 18) + 'px';
      }
      return;
    }
    const x = Math.min(d.start.x, p.x), y = Math.min(d.start.y, p.y);
    const w = Math.abs(p.x - d.start.x), hh = Math.abs(p.y - d.start.y);
    d.preview.style.left = x + 'px';
    d.preview.style.top = y + 'px';
    d.preview.style.width = w + 'px';
    d.preview.style.height = hh + 'px';
  }

  finishDraw(d, p, e) {
    const base = { page: d.page, color: d.color, author: '我', ts: Date.now() };
    const sw = this.cb.getStrokeWidth?.() || 2;
    if (d.tool === 'ink') {
      d.svg?.remove();
      if (!d.points || d.points.length < 2) return;
      const pts = d.points.map((pt) => {
        const pdf = this.toPdf(d.pageEl, pt.x, pt.y);
        return [pdf[0], pdf[1]];
      });
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      this.cb.onCreateAnnot?.({
        ...base, type: 'ink', points: pts, strokeWidth: sw,
        rects: [[Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]],
      });
      return;
    }
    if (d.tool === 'measure') {
      d.svg?.remove();
      d.badge?.remove();
      const a = d.startPt;
      const b = this.toPdf(d.pageEl, p.x, p.y);
      const unit = this.cb.getMeasureUnit?.() || 'mm';
      const m = calcMeasure(a, b, unit);
      if (m.distPt < 2) return;
      const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      this.cb.onMeasure?.(m);
      this.cb.onCreateAnnot?.({
        ...base, type: 'measure', color: '#1473e6', rects: [rect], points: [a, b],
        unit, content: m.label, strokeWidth: 1.5,
      });
      return;
    }
    const a = this.toPdf(d.pageEl, d.start.x, d.start.y);
    const b = this.toPdf(d.pageEl, p.x, p.y);
    const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    if (rect[2] - rect[0] < 2 || rect[3] - rect[1] < 2) {
      rect[2] = rect[0] + 60;
      rect[3] = rect[1] + 24;
    }
    if (d.tool === 'redact') this.cb.onRedact?.(rect, d.page);
    else if (d.tool === 'rect') this.cb.onCreateAnnot?.({ ...base, type: 'rect', rects: [rect], strokeWidth: sw });
    else if (d.tool === 'circle') this.cb.onCreateAnnot?.({ ...base, type: 'circle', rects: [rect], strokeWidth: sw });
    else if (d.tool === 'arrow') this.cb.onCreateAnnot?.({ ...base, type: 'arrow', rects: [rect], points: [a, b], strokeWidth: sw });
    else if (d.tool === 'line') this.cb.onCreateAnnot?.({ ...base, type: 'line', rects: [rect], points: [a, b], strokeWidth: sw });
    else if (d.tool.startsWith('form_')) {
      const fieldType = d.tool.replace('form_', '');
      const fRect = fieldType === 'check'
        ? [rect[0], rect[1], rect[0] + Math.max(16, Math.min(24, rect[2] - rect[0])), rect[1] + Math.max(16, Math.min(24, rect[3] - rect[1]))]
        : [rect[0], rect[1], Math.max(rect[2], rect[0] + 90), Math.max(rect[3], rect[1] + 22)];
      this.cb.onCreateFormField?.({ page: d.page, rect: fRect, fieldType });
    }
    if (!this.cb.isSticky?.() && !['redact'].includes(d.tool)) this.cb.onDrawDone?.(d.tool);
  }

  startAnnotMove(e, annotEl) {
    const a = this.doc.annots.find((x) => x.id === annotEl.dataset.id);
    // 已经写进文件的不再挪（字节里已有它）
    if (!a || a.inFile || !['note', 'textbox', 'image', 'sign', 'stamp', 'rect', 'circle', ...MARK_TYPES].includes(a.type)) return;
    this.drag = {
      kind: 'annot-move', id: a.id, el: annotEl, startX: e.clientX, startY: e.clientY,
      orig: a.rects[0].slice(), pageEl: annotEl.closest('.page'), dx: 0, dy: 0,
    };
    try { annotEl.setPointerCapture?.(e.pointerId); } catch {}
  }

  /* 用方向键微调位置：1pt，按住 Shift 是 10pt */
  nudge(id, dx, dy) {
    const a = this.doc?.annots.find((x) => x.id === id);
    if (!a || a.inFile || !['note', 'textbox', 'image', 'sign', 'stamp', 'rect', 'circle', ...MARK_TYPES].includes(a.type)) return;
    a.rects = a.rects.map((r) => [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy]);
    if (a.points) a.points = a.points.map((p) => [p[0] + dx, p[1] + dy]);
    this.cb.onAnnotChanged?.(a.id);
    this.renderAnnotations();
  }

  finishAnnotMove(d) {
    d.el.style.transform = '';
    const a = this.doc.annots.find((x) => x.id === d.id);
    if (!a) return;
    const vp = this.pageEls[a.page - 1]?._vp;
    if (!vp || (Math.abs(d.px || 0) < 1 && Math.abs(d.py || 0) < 1)) return;
    const p0 = vp.convertToPdfPoint(0, 0);
    const p1 = vp.convertToPdfPoint(d.px || 0, d.py || 0);
    const ddx = p1[0] - p0[0];
    const ddy = p1[1] - p0[1];
    if (Math.abs(ddx) < 0.5 && Math.abs(ddy) < 0.5) return;
    a.rects[0] = [d.orig[0] + ddx, d.orig[1] + ddy, d.orig[2] + ddx, d.orig[3] + ddy];
    if (a.points) a.points = a.points.map((p) => [p[0] + ddx, p[1] + ddy]);
    this.cb.onAnnotChanged?.(a.id);
    this.renderAnnotations();
  }

  /* ── 注释渲染 ─────────────────────────────────────────── */
  renderAnnotations() {
    if (!this.doc) return;
    for (let i = 0; i < this.pageEls.length; i++) this.renderAnnotationsFor(i);
  }

  renderAnnotationsFor(idx) {
    const el = this.pageEls[idx];
    if (!el) return;
    const layer = el.querySelector('.annot-layer');
    if (!layer) return;
    const vp = el._vp;
    if (!vp) return;
    const page = idx + 1;
    layer.replaceChildren();
    const list = this.doc.annots.filter((a) => a.page === page && !a.inFile);
    for (const a of list) layer.append(this.annotEl(a, vp));
    const newFields = (this.doc.newFields || []).filter((f) => f.page === page);
    for (const f of newFields) {
      const rr = vp.convertToViewportRectangle(f.rect);
      const box = h('div', {
        class: 'annot form-draft' + (this.selectedId === f.id ? ' selected' : ''),
        dataset: { id: f.id, type: 'form_draft' },
        style: {
          left: Math.min(rr[0], rr[2]) + 'px', top: Math.min(rr[1], rr[3]) + 'px',
          width: Math.abs(rr[2] - rr[0]) + 'px', height: Math.abs(rr[3] - rr[1]) + 'px',
        },
        text: f.fieldType === 'check' ? '☑' : f.fieldType === 'dropdown' ? `${f.name} ▾` : f.name,
      });
      box.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectedId = f.id;
        this.cb.onSelect?.(f.id);
        this.renderAnnotations();
      });
      layer.append(box);
    }
    const reds = (this.doc.redacts || []).filter((r) => r.page === page);
    for (const r of reds) {
      const rr = vp.convertToViewportRectangle(r.rect);
      const d = h('div', { class: 'annot', style: { position: 'absolute', background: 'rgba(215,55,63,.28)', border: '1px solid #d7373f', pointerEvents: 'none' } });
      d.style.left = Math.min(rr[0], rr[2]) + 'px';
      d.style.top = Math.min(rr[1], rr[3]) + 'px';
      d.style.width = Math.abs(rr[2] - rr[0]) + 'px';
      d.style.height = Math.abs(rr[3] - rr[1]) + 'px';
      layer.append(d);
    }
  }

  annotEl(a, vp, svg) {
    const r = vp.convertToViewportRectangle(a.rects[0]);
    const left = Math.min(r[0], r[2]), top = Math.min(r[1], r[3]);
    const w = Math.abs(r[2] - r[0]), hh = Math.abs(r[3] - r[1]);
    const color = a.color || COLOR_DEFAULT;
    let el;
    if (a.type === 'highlight') {
      el = h('div', { class: 'annot hl', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', background: hexA(color, .38) } });
      if (a.rects.length > 1) {
        el = h('div', { class: 'annot hl', style: { left: '0', top: '0', width: '100%', height: '100%', background: 'transparent', pointerEvents: 'none' } });
        a.rects.forEach((rect) => {
          const q = vp.convertToViewportRectangle(rect);
          el.append(h('div', { style: { position: 'absolute', left: Math.min(q[0], q[2]) + 'px', top: Math.min(q[1], q[3]) + 'px', width: Math.abs(q[2] - q[0]) + 'px', height: Math.abs(q[3] - q[1]) + 'px', background: hexA(color, .38) } }));
        });
      }
    } else if (a.type === 'underline') {
      if (a.rects.length > 1) {
        el = h('div', { class: 'annot ul-group', style: { left: '0', top: '0', width: '100%', height: '100%', background: 'transparent', pointerEvents: 'none' } });
        a.rects.forEach((rect) => {
          const q = vp.convertToViewportRectangle(rect);
          el.append(h('div', { class: 'ul-seg', style: { position: 'absolute', left: Math.min(q[0], q[2]) + 'px', top: Math.min(q[1], q[3]) + 'px', width: Math.abs(q[2] - q[0]) + 'px', height: Math.abs(q[3] - q[1]) + 'px', borderBottom: `2px solid ${color}` } }));
        });
      } else {
        el = h('div', { class: 'annot ul', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', borderColor: color } });
      }
    } else if (a.type === 'strikeout') {
      if (a.rects.length > 1) {
        el = h('div', { class: 'annot strike-group', style: { left: '0', top: '0', width: '100%', height: '100%', background: 'transparent', pointerEvents: 'none' } });
        a.rects.forEach((rect) => {
          const q = vp.convertToViewportRectangle(rect);
          const cy = Math.min(q[1], q[3]) + Math.abs(q[3] - q[1]) / 2;
          el.append(h('div', { class: 'strike-seg', style: { position: 'absolute', left: Math.min(q[0], q[2]) + 'px', top: cy + 'px', width: Math.abs(q[2] - q[0]) + 'px', borderTop: `2px solid ${color}` } }));
        });
      } else {
        el = h('div', { class: 'annot strike', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', color } });
      }
    } else if (MARK_TYPES.has(a.type)) {
      const url = a.dataUrl || (a.dataUrl = markToPng(a.type, color));
      el = h('img', { class: 'annot img mark', src: url, style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px' } });
    } else if (a.type === 'note') {
      el = h('div', { class: 'annot note', title: a.content || '便签', html: icon('comment', 14), style: { left: left + 'px', top: top + 'px', background: color } });
    } else if (a.type === 'rect') {
      el = h('div', { class: 'annot box', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', borderColor: color, borderWidth: `${a.strokeWidth || 2}px` } });
    } else if (a.type === 'circle') {
      el = h('div', { class: 'annot box circle', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', borderColor: color, borderWidth: `${a.strokeWidth || 2}px` } });
    } else if (a.type === 'stamp') {
      const url = a.dataUrl || (a.dataUrl = stampToPng(a.content || '已批准', color, a.subtext || ''));
      el = h('img', { class: 'annot img stamp', src: url, style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px' } });
    } else if (a.type === 'textbox') {
      const canvas = h('canvas', { class: 'tb-canvas' });
      const edit = h('div', { class: 'tb-edit', contenteditable: 'true', spellcheck: 'false' });
      el = h('div', {
        class: 'annot textbox',
        style: {
          left: left + 'px', top: top + 'px',
          width: Math.max(40, w) + 'px',
          height: Math.max(16, hh) + 'px',
          background: a.erase ? '#ffffff' : 'transparent',
        },
      }, canvas, edit);
      el._a = a;
      el._vp = vp;
      this.paintTextbox(el);

      edit.textContent = a.content || '';
      const readText = () => readEditable(edit);
      const syncHeight = () => {
        const hpt = textBoxHeight(a, Math.max(8, a.rects[0][2] - a.rects[0][0]));
        if (Math.abs(hpt - (a.rects[0][3] - a.rects[0][1])) > 0.5) {
          a.rects[0][1] = a.rects[0][3] - hpt;
          this.placeTextbox(el, a, vp);
          this.cb.onAnnotChanged?.(a.id);
        }
      };
      edit.addEventListener('input', () => { this.cb.onTextEdit?.(a.id, readText()); syncHeight(); });
      edit.addEventListener('blur', () => {
        if (!readText().trim()) { this.cb.onDeleteAnnot?.(a.id); return; }
        syncHeight();
        el.classList.remove('editing');
        this.paintTextbox(el);
        this.cb.onTextCommit?.(a.id);
      });
      // 还拿着「文本框」工具时，点已有的框只是继续输入，不要再叠一个新的
      el.addEventListener('pointerdown', (e) => { if (this.tool !== 'select') e.stopPropagation(); });
      el.addEventListener('dblclick', (e) => { e.stopPropagation(); this.enterTextEdit(el); });
    } else if (a.type === 'image' || a.type === 'sign') {
      el = h('img', { class: 'annot img', src: a.dataUrl, style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px', transform: this.rasterTransform(a) } });
    } else if (a.type === 'ink') {
      el = h('div', { class: 'annot ink', style: { left: left + 'px', top: top + 'px', width: Math.max(2, w) + 'px', height: Math.max(2, hh) + 'px', pointerEvents: 'none' } });
      const ns = 'http://www.w3.org/2000/svg';
      const svg2 = document.createElementNS(ns, 'svg');
      svg2.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none';
      const d = (a.points || []).map((pt, i) => {
        const q = vp.convertToViewportPoint(pt[0], pt[1]);
        return (i ? 'L' : 'M') + (q[0] - left).toFixed(1) + ' ' + (q[1] - top).toFixed(1);
      }).join(' ');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', String(a.strokeWidth || 2));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      const hit = document.createElementNS(ns, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('fill', 'none');
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', '14');
      hit.style.pointerEvents = 'stroke';
      hit.style.cursor = 'pointer';
      svg2.append(path, hit);
      el.append(svg2);
    } else if (a.type === 'arrow' || a.type === 'line') {
      const isLine = a.type === 'line';
      el = h('div', { class: 'annot arrow', style: { left: left + 'px', top: top + 'px', width: Math.max(2, w) + 'px', height: Math.max(2, hh) + 'px', pointerEvents: 'none' } });
      const p1 = vp.convertToViewportPoint(a.points[0][0], a.points[0][1]);
      const p2 = vp.convertToViewportPoint(a.points[1][0], a.points[1][1]);
      const d = `M${(p1[0] - left).toFixed(1)} ${(p1[1] - top).toFixed(1)} L${(p2[0] - left).toFixed(1)} ${(p2[1] - top).toFixed(1)}`;
      const ns = 'http://www.w3.org/2000/svg';
      const svg2 = document.createElementNS(ns, 'svg');
      svg2.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none';
      const line = document.createElementNS(ns, 'path');
      line.setAttribute('d', d);
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', String(a.strokeWidth || 2));
      line.setAttribute('fill', 'none');
      if (!isLine) line.setAttribute('marker-end', `url(#arw-${a.id})`);
      const hit = document.createElementNS(ns, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('fill', 'none');
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', '14');
      hit.style.pointerEvents = 'stroke';
      hit.style.cursor = 'pointer';
      if (!isLine) {
        const defs = document.createElementNS(ns, 'defs');
        const marker = document.createElementNS(ns, 'marker');
        marker.setAttribute('id', `arw-${a.id}`);
        marker.setAttribute('markerWidth', '8');
        marker.setAttribute('markerHeight', '8');
        marker.setAttribute('refX', '6');
        marker.setAttribute('refY', '3');
        marker.setAttribute('orient', 'auto');
        const tip = document.createElementNS(ns, 'path');
        tip.setAttribute('d', 'M0,0 L6,3 L0,6 Z');
        tip.setAttribute('fill', color);
        marker.append(tip);
        defs.append(marker);
        svg2.append(defs, line, hit);
      } else {
        svg2.append(line, hit);
      }
      el.append(svg2);
    } else if (a.type === 'measure') {
      el = h('div', { class: 'annot measure', style: { left: left + 'px', top: top + 'px', width: Math.max(2, w) + 'px', height: Math.max(2, hh) + 'px', pointerEvents: 'none' } });
      const p1 = vp.convertToViewportPoint(a.points[0][0], a.points[0][1]);
      const p2 = vp.convertToViewportPoint(a.points[1][0], a.points[1][1]);
      const x1 = p1[0] - left, y1 = p1[1] - top, x2 = p2[0] - left, y2 = p2[1] - top;
      const ns = 'http://www.w3.org/2000/svg';
      const svg2 = document.createElementNS(ns, 'svg');
      svg2.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none';
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const nx = (-(y2 - y1) / len) * 5, ny = ((x2 - x1) / len) * 5;
      const d = `M${x1.toFixed(1)} ${y1.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} M${(x1 - nx).toFixed(1)} ${(y1 - ny).toFixed(1)} L${(x1 + nx).toFixed(1)} ${(y1 + ny).toFixed(1)} M${(x2 - nx).toFixed(1)} ${(y2 - ny).toFixed(1)} L${(x2 + nx).toFixed(1)} ${(y2 + ny).toFixed(1)}`;
      const line = document.createElementNS(ns, 'path');
      line.setAttribute('d', d);
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', '1.6');
      line.setAttribute('fill', 'none');
      const hit = document.createElementNS(ns, 'path');
      hit.setAttribute('d', `M${x1.toFixed(1)} ${y1.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)}`);
      hit.setAttribute('fill', 'none');
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', '14');
      hit.style.pointerEvents = 'stroke';
      hit.style.cursor = 'pointer';
      svg2.append(line, hit);
      const unit = this.cb.getMeasureUnit?.() || a.unit || 'mm';
      const m = calcMeasure(a.points[0], a.points[1], unit);
      const badge = h('div', { class: 'measure-badge', text: m.label });
      badge.style.left = ((x1 + x2) / 2) + 'px';
      badge.style.top = ((y1 + y2) / 2) + 'px';
      el.append(svg2, badge);
    } else {
      el = h('div', { class: 'annot', style: { left: left + 'px', top: top + 'px', width: w + 'px', height: hh + 'px' } });
    }
    el.dataset.id = a.id;
    el.dataset.type = a.type;
    el.classList.toggle('selected', this.selectedId === a.id);
    if (this.selectedId === a.id) {
      el.append(h('button', { class: 'del', html: icon('close', 10), title: '删除注释', onclick: (ev) => { ev.stopPropagation(); this.cb.onDeleteAnnot?.(a.id); } }));
    }
    return el;
  }

  /* ── 表单 ─────────────────────────────────────────────── */
  async buildFormLayer(idx, vp) {
    const el = this.pageEls[idx];
    if (!el || !this.doc) return;
    const layer = el.querySelector('.form-layer');
    layer.replaceChildren();
    const widgets = await getWidgets(this.doc.pdf, idx + 1);
    const fieldValues = this.doc.fields || {};
    const seen = new Set();
    for (const w of widgets) {
      if (!w.fieldName) continue;
      const key = w.fieldName;
      if (seen.has(key + (w.id || ''))) continue;
      seen.add(key + (w.id || ''));
      const rr = vp.convertToViewportRectangle(w.rect);
      const left = Math.min(rr[0], rr[2]), top = Math.min(rr[1], rr[3]);
      const width = Math.max(6, Math.abs(rr[2] - rr[0])), height = Math.max(6, Math.abs(rr[3] - rr[1]));
      let inp;
      const val = fieldValues[key] !== undefined ? fieldValues[key] : (w.fieldValue ?? '');
      if (w.fieldType === 'Tx') {
        inp = h('input', { type: 'text', value: val, style: { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' } });
        if (w.multiLine) {
          inp = h('textarea', { style: { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' } });
          inp.value = val;
        }
        inp.addEventListener('input', () => this.cb.onField?.(key, inp.value));
        inp.addEventListener('change', () => this.cb.onField?.(key, inp.value));
      } else if (w.fieldType === 'Btn' && w.checkBox) {
        inp = h('input', { type: 'checkbox', style: { left: left + 'px', top: top + 'px', width: Math.min(18, width) + 'px', height: Math.min(18, height) + 'px' } });
        inp.checked = !!(fieldValues[key] ?? w.fieldValue);
        inp.addEventListener('change', () => this.cb.onField?.(key, inp.checked));
      } else if (w.fieldType === 'Btn' && w.radioButton) {
        inp = h('input', { type: 'radio', name: key, value: w.buttonValue || '', style: { left: left + 'px', top: top + 'px', width: Math.min(18, width) + 'px', height: Math.min(18, height) + 'px' } });
        inp.checked = (fieldValues[key] ?? w.fieldValue) === (w.buttonValue || '');
        inp.addEventListener('change', () => this.cb.onField?.(key, w.buttonValue));
      } else if (w.fieldType === 'Ch') {
        inp = h('select', { style: { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' } });
        const opts = w.options || [];
        inp.append(h('option', { value: '', text: '—' }));
        for (const o of opts) inp.append(h('option', { value: o.exportValue || o.displayValue, text: o.displayValue }));
        inp.value = fieldValues[key] ?? w.fieldValue ?? '';
        inp.addEventListener('change', () => this.cb.onField?.(key, inp.value));
      } else {
        continue;
      }
      inp.dataset.field = key;
      layer.append(inp);
    }
  }

  /* ── 搜索高亮 ─────────────────────────────────────────── */
  renderSearchHits() {
    for (let i = 0; i < this.pageEls.length; i++) this.renderSearchHitsFor(i);
  }

  renderSearchHitsFor(idx) {
    const el = this.pageEls[idx];
    if (!el) return;
    const layer = el.querySelector('.search-hits');
    if (!layer) return;
    layer.replaceChildren();
    const vp = el._vp;
    const hits = (this.doc?.searchHits || []).filter((s) => s.page === idx + 1);
    if (!vp || !hits.length) return;
    for (const hit of hits) {
      for (const rect of hit.rects) {
        const r = vp.convertToViewportRectangle(rect);
        const d = h('i', { class: hit.index === this.doc.currentHit ? 'cur' : '' });
        d.style.left = Math.min(r[0], r[2]) + 'px';
        d.style.top = Math.min(r[1], r[3]) + 'px';
        d.style.width = Math.abs(r[2] - r[0]) + 'px';
        d.style.height = Math.abs(r[3] - r[1]) + 'px';
        layer.append(d);
      }
    }
  }

  /* ── 缩略图 ───────────────────────────────────────────── */
  async renderThumb(pageNum, canvas, width = 116) {
    if (!this.doc) return;
    const page = await this.doc.pdf.getPage(pageNum);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = width / vp0.width;
    const vp = page.getViewport({ scale });
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, background: '#fff', annotationMode: 1 }).promise;
  }
}

/** contenteditable 里按回车会生成 <div>/<br>，直接取 textContent 会把换行吃掉 */
function readEditable(root) {
  let out = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeName === 'BR') out += '\n';
      else if (c.nodeName === 'DIV' || c.nodeName === 'P') {
        if (out && !out.endsWith('\n')) out += '\n';
        walk(c);
      } else {
        walk(c);
      }
    }
  };
  walk(root);
  return out.replace(/\n$/, '');
}

function hexA(hex, alpha) {  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(255,225,77,${alpha})`;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
}

/** 合并同一行相邻矩形，减少注释碎片 */
function mergeRects(rects) {
  const sorted = rects.slice().sort((a, b) => (Math.abs(a[1] - b[1]) > 2 ? b[1] - a[1] : a[0] - b[0]));
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - r[1]) < 1.5 && Math.abs(last[3] - r[3]) < 1.5 && r[0] - last[2] < 6) {
      last[2] = Math.max(last[2], r[2]);
      last[1] = Math.min(last[1], r[1]);
      last[3] = Math.max(last[3], r[3]);
    } else {
      out.push(r.slice());
    }
  }
  return out;
}

export function calcMeasure(a, b, unit = 'mm') {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  const distPt = Math.hypot(dx, dy);
  const angle = Math.round((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI) * 10) / 10;
  const factors = { pt: 1, in: 1 / 72, cm: 2.54 / 72, mm: 25.4 / 72 };
  const f = factors[unit] || factors.mm;
  const fmt = (v) => (unit === 'pt' ? (v * f).toFixed(1) : (v * f).toFixed(2));
  return {
    dx, dy, distPt, angle, unit,
    dxLabel: `${fmt(dx)} ${unit}`,
    dyLabel: `${fmt(dy)} ${unit}`,
    label: `${fmt(distPt)} ${unit}`,
  };
}
