import {
  $, $$, h, uid, clamp, fmtBytes, fmtDate, truncate, escapeHtml, hexToRgb01, rgb01ToHex,
  blobToDataURL, bytesToDataURL, debounce,
} from './util.mjs';
import { icon } from './icons.mjs';
import { loadPdf, getTextContent, renderPageOffscreen, getPageViewport } from './engine.mjs';
import { Viewer } from './viewer.mjs';
import * as ops from './ops.mjs';
import { createMenuController } from './menus.mjs';
import { createPanels } from './panels.mjs';
import { registerBridge } from './bridge.mjs';
import { registerSmoke } from './smoke.mjs';
import {
  renderToolsCenter, renderSubbar, renderOrganizeCanvas,
  renderCompareCanvas, renderCombineCanvas, renderCreatePdfCanvas, comparePdfBytes,
} from './views.mjs';

const APP_VERSION = '2.0.0';
const P = window.minipdf;

/* ────────────────────────────────────────────────────────────
   状态
   ──────────────────────────────────────────────────────────── */
const S = {
  docs: [],
  activeId: null,
  color: '#ffe14d',
  tool: 'select',
  theme: localStorage.getItem('minipdf.theme') || 'light',
  sidePanel: 'thumbs',
  sideOpen: true,
  toolsOpen: true,
  organize: false,
  selectedPages: new Set(),
  lastSignature: null,
  assetRatio: 2.6,
  fontSize: 12,
  textStyle: { ...ops.TEXT_STYLE_DEFAULT },
  eraseUnder: true,
  suggestions: [],
  panelTool: null,
  barPinned: false,
  measureUnit: 'mm',
  lastMeasure: null,
  strokeWidth: 2,
  stampPreset: { label: '已批准', color: '#2fb344', withDate: true },
  viewMode: 'home',       // home | tools | doc | canvas
  canvasMode: null,       // organize | compare | combine | create
  stickyTool: false,
  lastSelectedPage: -1,
  commentFilter: 'all',
  commentSort: 'page',
  commentQuery: '',
};

const PALETTE = ['#ffe14d', '#ff9f1a', '#e8453c', '#2fb344', '#1473e6', '#8e5bd8', '#111111'];

const viewer = new Viewer({
  viewerEl: $('#viewer'),
  pagesEl: $('#pages'),
  onPageChange: (n, total) => {
    $('#pageInput').value = String(n);
    $('#pageTotal').textContent = String(total);
    updateThumbsActive();
    updateStatus();
  },
  onZoom: (scale, mode) => {
    const pct = Math.round(scale * 100) + '%';
    $('#zoomLabel').textContent = pct;
    $('#stZoom').textContent = pct;
  },
  onMarkup: (tool, items) => {
    toPdfAction(() => {
      pushSnapshot();
      const map = { highlight: 'highlight', underline: 'underline', strikeout: 'strikeout' };
      for (const it of items) {
        active.annots.push({
          id: uid(), page: it.page, type: map[tool], rects: it.rects,
          color: tool === 'highlight' ? S.color : S.color, author: '我', ts: Date.now(), inFile: false,
        });
      }
      markDirty();
      viewer.renderAnnotations();
      renderComments();
      toast(`已添加 ${items.length} 处${labelOf(tool)}`);
    });
  },
  onCreateAnnot: (partial) => createAnnot(partial),
  onDeleteAnnot: (id) => deleteAnnot(id),
  onTextEdit: (id, text) => {
    const a = active?.annots.find((x) => x.id === id);
    if (!a) return;
    a.content = text;
    markDirty();
  },
  onAnnotChanged: () => markDirty(),
  onField: (name, val) => {
    active.fields[name] = val;
    markDirty();
  },
  onRedact: (rect, page) => {
    pushSnapshot();
    active.redacts.push({ page, rect, id: uid() });
    markDirty();
    viewer.renderAnnotations();
    openToolPanel('redact');
  },
  getColor: () => S.color,
  getSignature: () => S.lastSignature,
  getImage: () => S.pendingImage,
  getAssetRatio: () => S.assetRatio || 2.6,
  getFontSize: () => S.fontSize || 12,
  getTextStyle: () => S.textStyle || ops.TEXT_STYLE_DEFAULT,
  getErase: () => S.eraseUnder !== false,
  getStrokeWidth: () => S.strokeWidth || 2,
  getStamp: () => S.stampPreset,
  getMeasureUnit: () => S.measureUnit || 'mm',
  isSticky: () => !!S.stickyTool,
  onDrawDone: () => { if (S.tool !== 'select') setTool('select'); },
  onCreateFormField: (nf) => {
    const d = active;
    if (!d) return;
    if (!d.newFields) d.newFields = [];
    const id = uid();
    d.newFields.push({ id, name: `${nf.fieldType}_${d.newFields.length + 1}`, defaultValue: '', options: '选项 1\n选项 2', ...nf });
    viewer.selectedId = id;
    markDirty();
    viewer.renderAnnotations();
    openToolPanel('forms');
    toast('已放置字段草稿，点「将新字段写入 PDF」落盘');
  },
  onMeasure: (m) => {
    S.lastMeasure = m;
    if (S.panelTool === 'measure') openToolPanel('measure');
  },
  onSelect: (id) => {
    const d = active;
    const isDraft = d?.newFields?.some((x) => x.id === id);
    if (isDraft) { openToolPanel('forms'); return; }
    const a = d?.annots.find((x) => x.id === id);
    if (a && a.type === 'textbox') {
      openToolPanel('textprops');
    } else if (a && (a.type === 'image' || a.type === 'sign')) {
      openToolPanel('objprops');
    } else if (S.panelTool === 'textprops' || S.panelTool === 'objprops') {
      openToolPanel(null);
    }
  },
  onTextCommit: () => { if (S.panelTool === 'textprops') openToolPanel('textprops'); },
  onEscape: () => setTool('select'),
});

/* ── 格式与对象属性面板（由 panels.mjs 提供） ────────────────── */
let _panels = null;
function panels() {
  if (!_panels) {
    _panels = createPanels({ S, getActive, viewer, markDirty, pushSnapshot, reloadDoc, openToolPanel, modal, pickImage, deleteAnnot, setTool, toast });
  }
  return _panels;
}

/* ────────────────────────────────────────────────────────────
   基础工具
   ──────────────────────────────────────────────────────────── */
function getActive() { return S.docs.find((d) => d.id === S.activeId) || null; }
Object.defineProperty(globalThis, 'active', { get: getActive, configurable: true });

function labelOf(tool) {
  return ({
    highlight: '高亮', underline: '下划线', strikeout: '删除线', note: '便签', textbox: '文本框',
    ink: '手绘', rect: '矩形', circle: '椭圆', line: '直线', arrow: '箭头', measure: '测距',
    stamp: '图章', sign: '签名', image: '图片', redact: '修订', eraser: '橡皮擦',
    checkmark: '对勾', cross: '叉号', circlemark: '圆圈', linemark: '横线', dotmark: '圆点',
  })[tool] || '注释';
}

function toast(msg, kind = '') {
  const root = $('#toastRoot');
  const t = h('div', { class: 'toast ' + kind, html: icon(kind === 'err' ? 'info' : kind === 'ok' ? 'check' : 'info', 15) + `<span>${escapeHtml(msg)}</span>` });
  root.append(t);
  setTimeout(() => {
    t.style.transition = 'opacity .25s, transform .25s';
    t.style.opacity = '0';
    t.style.transform = 'translateY(4px)';
    setTimeout(() => t.remove(), 260);
  }, kind === 'err' ? 4200 : 2600);
}

function markDirty() {
  const d = active;
  if (!d) return;
  d.dirty = true;
  renderTabs();
  updateStatus();
}

function pushSnapshot() {
  const d = active;
  if (!d) return;
  d.past.push({
    bytes: d.bytes.slice(),
    annots: JSON.parse(JSON.stringify(d.annots)),
    redacts: JSON.parse(JSON.stringify(d.redacts)),
    fields: { ...d.fields },
    label: '编辑',
  });
  if (d.past.length > 12) d.past.shift();
  d.future.length = 0;
  updateUndoButtons();
}

function updateUndoButtons() {
  const d = active;
  const canUndo = !!(d && d.past.length);
  const canRedo = !!(d && d.future.length);
  $$('[data-act="undo"]').forEach((b) => (b.disabled = !canUndo));
  $$('[data-act="redo"]').forEach((b) => (b.disabled = !canRedo));
}

async function undo() {
  const d = active;
  if (!d || !d.past.length) return;
  const cur = { bytes: d.bytes.slice(), annots: JSON.parse(JSON.stringify(d.annots)), redacts: JSON.parse(JSON.stringify(d.redacts)), fields: { ...d.fields } };
  const snap = d.past.pop();
  d.future.push(cur);
  await applySnapshot(d, snap, '已撤销');
}

async function redo() {
  const d = active;
  if (!d || !d.future.length) return;
  const cur = { bytes: d.bytes.slice(), annots: JSON.parse(JSON.stringify(d.annots)), redacts: JSON.parse(JSON.stringify(d.redacts)), fields: { ...d.fields } };
  const snap = d.future.pop();
  d.past.push(cur);
  await applySnapshot(d, snap, '已重做');
}

async function applySnapshot(d, snap, msg = '已撤销') {
  d.bytes = snap.bytes;
  d.annots = snap.annots;
  d.redacts = snap.redacts;
  d.fields = snap.fields;
  d.dirty = true;
  await reloadDoc(d, { keepBytes: true });
  updateUndoButtons();
  renderComments();
  toast(msg);
}

/* ────────────────────────────────────────────────────────────
   打开 / 关闭 / 保存
   ──────────────────────────────────────────────────────────── */

/** 读取文件里已有的注释，保留 MiniPDF 自己写入的真实 /NM 以便重开后删除 */
const ANNOT_TYPES = { Highlight: 'highlight', Underline: 'underline', StrikeOut: 'strikeout', Text: 'note', Square: 'rect', Circle: 'circle', Ink: 'ink', Line: 'arrow' };
async function loadExistingAnnots(doc) {
  let metaMap = {};
  try { metaMap = await ops.readAnnotNames(doc.bytes); } catch { metaMap = {}; }
  const out = [];
  const max = Math.min(doc.numPages, 400);
  for (let i = 1; i <= max; i++) {
    let list = [];
    try {
      const page = await doc.pdf.getPage(i);
      list = await page.getAnnotations({ intent: 'display' });
    } catch { continue; }
    const metas = (metaMap[i] || []).slice();
    const used = new Set();
    for (const a of list) {
      const type = ANNOT_TYPES[a.subtype];
      if (!type) continue;
      const r = a.rect || [0, 0, 0, 0];
      const rect = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
      let matched = null;
      for (let m = 0; m < metas.length; m++) {
        if (used.has(m)) continue;
        const it = metas[m];
        if (it.subtype !== a.subtype) continue;
        if (it.rect && Math.abs(it.rect[0] - rect[0]) < 2 && Math.abs(it.rect[1] - rect[1]) < 2) {
          matched = it; used.add(m); break;
        }
      }
      const author = (matched && matched.t) || (a.titleObj && a.titleObj.str) || a.title || '原文件';
      const isOwn = !!(matched && matched.nm && (matched.t === 'MiniPDF' || matched.t === '我'));
      out.push({
        id: isOwn ? matched.nm : 'file-' + i + '-' + out.length,
        page: i,
        type,
        rects: [rect],
        color: pdfColor(a.color),
        content: (a.contentsObj && a.contentsObj.str) || a.contents || '',
        author,
        ts: Date.now(),
        inFile: true,
        removable: isOwn,
      });
    }
  }
  doc.annots = out;
}

function pdfColor(c) {
  if (!Array.isArray(c) && !(c && c.length)) return '#ffe14d';
  const arr = Array.from(c).map((v) => (v <= 1 ? v * 255 : v));
  return '#' + arr.slice(0, 3).map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
}

async function openFromBytes(bytes, { path = null, name = '未命名.pdf', activate = true } = {}) {
  try {
    const loaded = await loadPdf(bytes);
    const doc = {
      id: uid(),
      path,
      name,
      bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
      pdf: loaded.pdf,
      numPages: loaded.numPages,
      pages: loaded.pages,
      meta: loaded.meta,
      outline: loaded.outline,
      attachments: loaded.attachments,
      annots: [],
      redacts: [],
      fields: {},
      newFields: [],
      deleted: [],
      past: [],
      future: [],
      dirty: false,
      searchHits: [],
      searchIndex: new Map(),
      currentHit: -1,
      ui: { pageIndex: 0, scaleMode: 'fit-width', scale: 1, rotation: 0 },
      loadedAt: Date.now(),
    };
    S.docs.push(doc);
    if (activate) await activateDoc(doc.id);
    else renderTabs();
    // 已有注释异步读，不挡打开速度
    loadExistingAnnots(doc).then(() => {
      if (S.activeId === doc.id && S.sidePanel === 'comments') renderComments();
    });
    return doc;
  } catch (err) {
    let msg;
    try {
      msg = err && err.name ? `${err.name}: ${err.message || ''} ${err.details || ''}` : (typeof err === 'string' ? err : JSON.stringify(err));
    } catch { msg = String(err); }
    if (err && err.name === 'PasswordException') msg = '文档已加密，请在原程序中解除密码后再打开';
    window.__lastOpenError = msg + '\n' + ((err && err.stack) || '');
    console.error('open failed', err && err.message, err && err.name, window.__lastOpenError);
    toast('打开失败：' + msg, 'err');
    return null;
  }
}

async function openDialog() {
  const files = await P.openPdf();
  for (const f of files) {
    await openFromBytes(f.data, { path: f.path, name: f.name, activate: false });
  }
  if (files.length) await activateDoc(S.docs[S.docs.length - 1].id);
  renderRecent();
}

async function openPath(path, name) {
  const r = await P.readFile(path);
  if (r.error) return toast('打开失败：' + r.error, 'err');
  await openFromBytes(r.data, { path: r.path, name: r.name });
}

async function activateDoc(id) {
  S.activeId = id;
  const d = active;
  if (!d) return;
  setViewMode('doc');
  viewer.setDoc(d);
  updateAnnotBar();
  $('#pageTotal').textContent = String(d.numPages);
  renderTabs();
  renderSidebar();
  updateStatus();
  updateUndoButtons();
  S.selectedPages.clear();
  if (S.organize) renderThumbs();
  $('#stSize').textContent = `${d.pages[0] ? Math.round(d.pages[0].w) + '×' + Math.round(d.pages[0].h) + ' pt' : '—'}`;
  if (S.panelTool) openToolPanel(S.panelTool);
}

async function closeDoc(id) {
  const idx = S.docs.findIndex((d) => d.id === id);
  if (idx < 0) return;
  const d = S.docs[idx];
  if (d.dirty) {
    const ok = await modal({
      title: '关闭前保存？',
      iconName: 'save',
      body: h('p', { text: `「${d.name}」有未保存的改动。关闭后这些改动会丢失。` }),
      actions: [
        { label: '取消', value: 'cancel' },
        { label: '不保存', value: 'discard' },
        { label: '保存', value: 'save', primary: true },
      ],
    });
    if (ok === 'cancel' || ok == null) return;
    if (ok === 'save') {
      const done = await saveDoc({ doc: d });
      if (!done) return;
    }
  }
  S.docs.splice(idx, 1);
  if (S.activeId === id) {
    S.activeId = null;
    const next = S.docs[Math.max(0, idx - 1)] || S.docs[0];
    if (next) await activateDoc(next.id);
    else showWelcome();
  } else renderTabs();
}

async function reloadDoc(d, { keepBytes = false } = {}) {
  const loaded = await loadPdf(d.bytes);
  d.pdf = loaded.pdf;
  d.numPages = loaded.numPages;
  d.pages = loaded.pages;
  d.meta = loaded.meta;
  d.outline = loaded.outline;
  d.attachments = loaded.attachments;
  d.searchHits = [];
  d.searchIndex = new Map();
  d.currentHit = -1;
  d.ui.pageIndex = Math.min(d.ui.pageIndex, d.numPages - 1);
  viewer.setDoc(d, { restore: true });
  renderTabs();
  renderSidebar();
  updateStatus();
}

function showWelcome() {
  setViewMode('home');
  viewer.clear();
  $('#pages').replaceChildren();
  $('#stFile').textContent = '未打开文档';
  $('#stSize').textContent = '—';
  $('#pageInput').value = '-';
  $('#pageTotal').textContent = '-';
  renderRecent();
  renderTabs();
}

async function saveDoc({ as = false, doc = null } = {}) {
  const d = doc || active;
  if (!d) return false;
  if (!window.PDFLib) {
    toast('PDF 写入库未载入', 'err');
    return false;
  }
  try {
    const pending = d.annots.filter((a) => !a.inFile);
    const removed = d.deleted.slice();
    let bytes = await ops.savePdf(d.bytes, pending, d.fields, { removed });
    if (d.newFields && d.newFields.length) {
      bytes = await ops.addFormFields(bytes, d.newFields);
      d.newFields = [];
    }
    let path = d.path;
    if (!path || as) {
      const suggest = d.name.replace(/\.pdf$/i, '') + (as ? ' - 副本' : '') + '.pdf';
      path = await P.savePdfDialog(suggest);
      if (!path) return false;
    }
    const r = await P.writeFile(path, bytes);
    if (!r.ok) throw new Error(r.error);
    d.path = path;
    d.name = path.split(/[\\/]/).pop();
    d.bytes = new Uint8Array(bytes);
    // 已烘焙进内容流的位图对象不再保留为可编辑注释，标准 PDF 注释标记为 inFile 且可删
    d.annots = d.annots.filter((a) => !ops.BAKED_TYPES.has(a.type));
    for (const a of d.annots) { a.inFile = true; if (!a.removable && a.removable !== false) a.removable = true; }
    d.deleted = [];
    d.dirty = false;
    d.past = [];
    d.future = [];
    updateUndoButtons();
    await reloadDoc(d);
    toast(`已保存 ${d.name}${pending.length ? `（${pending.length} 处改动已写入）` : ''}`, 'ok');
    return true;
  } catch (err) {
    const msg = /encrypted/i.test(String(err)) ? '文档有加密保护，MiniPDF 暂不支持写回加密文件' : (err.message || String(err));
    toast('保存失败：' + msg, 'err');
    return false;
  }
}

/* ────────────────────────────────────────────────────────────
   标签栏
   ──────────────────────────────────────────────────────────── */
function renderTabs() {
  const box = $('#tabs');
  box.replaceChildren();
  for (const d of S.docs) {
    const tab = h('button', {
      class: 'doc-tab' + (d.id === S.activeId ? ' active' : ''),
      dataset: { id: d.id },
      title: d.path || d.name,
      onclick: () => activateDoc(d.id),
    },
      h('span', { class: 'tab-ic', html: icon('mark', 13) }),
      h('span', { class: 'tab-title', text: d.name }),
      d.dirty ? h('span', { class: 'dot' }) : null,
      h('span', {
        class: 'tab-close', html: icon('close', 11),
        onclick: (e) => { e.stopPropagation(); closeDoc(d.id); },
      }),
    );
    box.append(tab);
  }
}

/* ────────────────────────────────────────────────────────────
   欢迎页
   ──────────────────────────────────────────────────────────── */
async function renderRecent() {
  const list = $('#recentList');
  if (!list) return;
  const items = await P.recent();
  list.replaceChildren();
  if (!items.length) {
    list.append(h('div', { class: 'empty', html: icon('clock', 26) + '<div>还没有打开过文件</div>' }));
    return;
  }
  for (const it of items.slice(0, 8)) {
    list.append(h('button', {
      class: 'recent-item' + (it.exists ? '' : ' missing'),
      onclick: () => (it.exists ? openPath(it.path) : toast('文件已不在原位置', 'err')),
      title: it.path,
    },
      h('span', { html: icon('mark', 18) }),
      h('span', { class: 'ri-main' },
        h('span', { class: 'ri-name', text: it.name }),
        h('span', { class: 'ri-path', text: it.path })),
      h('span', { class: 'ri-meta', text: it.exists ? fmtBytes(it.size) : '缺失' }),
    ));
  }
}

function setViewMode(mode, canvasMode = null) {
  S.viewMode = mode;
  S.canvasMode = mode === 'canvas' ? canvasMode : null;
  document.body.classList.toggle('no-doc', !active);
  document.body.classList.toggle('view-home', mode === 'home');
  document.body.classList.toggle('view-tools', mode === 'tools');
  document.body.classList.toggle('view-canvas', mode === 'canvas');
  $('#tabHome')?.classList.toggle('active', mode === 'home');
  $('#tabTools')?.classList.toggle('active', mode === 'tools');
  $('#welcome')?.classList.toggle('hidden', mode !== 'home');
  $('#toolsCenter')?.classList.toggle('hidden', mode !== 'tools');
  $('#appCanvas')?.classList.toggle('hidden', mode !== 'canvas');
  if (mode === 'home') renderRecent();
  if (mode === 'tools') renderToolsCenter({ onOpenTool: openFeature, toast });
  if (mode === 'doc') {
    updateAnnotBar();
    renderTabs();
    renderSidebar();
  }
  refreshSubbar();
}

function openFeature(key, { needsDoc = false } = {}) {
  if (key === 'combine' || key === 'compare' || key === 'create') {
    openCanvasView(key);
    return;
  }
  if (needsDoc && !active) {
    openDialog().then(() => { if (active) openFeature(key, { needsDoc: false }); });
    return;
  }
  if (key === 'organize') {
    S.organize = true;
    openCanvasView('organize');
    return;
  }
  if (active) setViewMode('doc');
  openToolPanel(key);
}

function openCanvasView(kind) {
  setViewMode('canvas', kind);
  const onClose = () => {
    S.organize = false;
    setViewMode(active ? 'doc' : 'tools');
    if (active) refreshSubbar();
  };
  if (kind === 'organize') {
    S.panelTool = 'organize';
    renderOrganizeCanvas({
      S, getActive, viewer,
      onMovePage: doMovePage,
      onRotateOne: async (i, deg) => { pushSnapshot(); active.bytes = await ops.rotatePages(active.bytes, [i], deg); active.dirty = true; await reloadDoc(active); openCanvasView('organize'); },
      onDeleteOne: async (i) => { S.selectedPages = new Set([i]); await deleteSelected(); openCanvasView('organize'); },
      onSelectPage: (i, e) => togglePageSelect(i, e, true),
      openToolPanel: () => openCanvasView('organize'),
    });
    refreshSubbar();
  } else if (kind === 'compare') {
    renderCompareCanvas({ P, S, getActive, onClose, toast });
  } else if (kind === 'combine') {
    renderCombineCanvas({ P, S, openFromBytes, onClose, toast });
  } else if (kind === 'create') {
    renderCreatePdfCanvas({ S, openFromBytes, onClose, toast });
  }
}

function refreshSubbar() {
  const key = S.viewMode === 'canvas' && S.canvasMode === 'organize' ? 'organize' : (S.viewMode === 'doc' ? S.panelTool : null);
  renderSubbar(key, {
    S, viewer, setTool, openToolPanel, toast,
    closeSubbar: () => { S.panelTool = null; S.organize = false; setTool('select'); if (S.viewMode === 'canvas') setViewMode(active ? 'doc' : 'tools'); renderToolsGrid(); refreshSubbar(); },
    actions: {
      addImage: async () => { const im = await pickImage(); if (im) { S.pendingImage = im; setTool('image'); toast('在页面上点一下放置图片'); } },
      addSign: async () => { const s = await pickSignature(); if (s) { setTool('sign'); toast('在页面上点一下放置签名'); } },
      cropPages: cropPagesPrompt,
      rotateSelected,
      deleteSelected,
      extractSelected,
      insertPdf,
      insertBlank: insertBlankCurrent,
      replacePage: replaceCurrentPage,
      applyRedaction,
      sanitizeDoc: sanitizeDocPrompt,
      selectRange: selectPageRange,
      clearForm: clearFormValues,
      commitNewFields,
    },
  });
}

function renderHomeTools() {
  const box = $('#homeTools');
  const tools = [
    ['create', 'filePlus', '创建 PDF', '空白 / 图片 / 文本', false],
    ['combine', 'merge', '合并文件', '多份合成一份', false],
    ['compare', 'compare', '比较文件', '双栏文本与像素对比', false],
    ['organize', 'pages', '组织页面', '旋转 / 排序 / 裁剪', true],
    ['annotate', 'highlight', '注释', '高亮 / 图形 / 图章', true],
    ['fill', 'signature', '填写和签名', '快捷标记 / 签名', true],
    ['forms', 'form', '准备表单', '添加 AcroForm 字段', true],
    ['watermark', 'watermark', '水印与贝茨', '水印 / 页眉 / 背景', true],
  ];
  box.replaceChildren();
  for (const [key, ic, name, desc, needsDoc] of tools) {
    box.append(h('button', { class: 'tip-card', onclick: () => openFeature(key, { needsDoc }) },
      h('span', { html: icon(ic, 20) }),
      h('b', { text: name }),
      h('span', { class: 'muted', text: desc })));
  }
}

/* ────────────────────────────────────────────────────────────
   侧栏
   ──────────────────────────────────────────────────────────── */
const SIDE_TITLES = { thumbs: '页面', outline: '书签', comments: '注释', attach: '附件', search: '搜索', props: '文档属性' };

function renderSidebar() {
  $('#sideTitle').textContent = SIDE_TITLES[S.sidePanel] || '面板';
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.panel === S.sidePanel));
  const body = $('#sideBody');
  body.replaceChildren();
  if (!active) {
    body.append(h('div', { class: 'empty', text: '未打开文档' }));
    return;
  }
  if (S.sidePanel === 'thumbs') renderThumbs();
  else if (S.sidePanel === 'outline') renderOutline();
  else if (S.sidePanel === 'comments') renderComments();
  else if (S.sidePanel === 'attach') renderAttach();
  else if (S.sidePanel === 'search') renderSearchPanel();
  else if (S.sidePanel === 'props') renderProps();
}

let _thumbObs = null;
function renderThumbs() {
  const d = active;
  const body = $('#sideBody');
  body.replaceChildren();
  if (_thumbObs) { _thumbObs.disconnect(); _thumbObs = null; }
  if (!d) return;
  if (S.organize) {
    body.append(h('div', { class: 'search-sum', text: `已选 ${S.selectedPages.size} 页 · 可拖拽调整顺序` }));
  }
  const list = h('div', { class: 'thumb-list' });
  _thumbObs = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const item = en.target;
      if (item.dataset.rendered) continue;
      item.dataset.rendered = '1';
      const cv = item.querySelector('canvas');
      const pageNum = Number(item.dataset.idx) + 1;
      viewer.renderThumb(pageNum, cv, 116);
      _thumbObs.unobserve(item);
    }
  }, { root: body, rootMargin: '220px 0px' });

  d.pages.forEach((p, i) => {
    const cw = 116;
    const ch = Math.max(24, Math.round((p.h / p.w) * cw));
    const holder = h('div', { class: 'thumb-canvas', style: { height: ch + 'px' } });
    const canvas = h('canvas');
    holder.append(canvas);
    const item = h('div', {
      class: 'thumb-item' + (i === (d.ui.pageIndex || 0) ? ' active' : ''),
      dataset: { idx: String(i) },
      draggable: 'true',
      onclick: (e) => {
        if (S.organize || e.ctrlKey || e.metaKey || e.shiftKey) {
          togglePageSelect(i, e);
        } else viewer.goToPage(i + 1);
      },
    },
      S.organize ? h('input', { type: 'checkbox', checked: S.selectedPages.has(i), onclick: (e) => { e.stopPropagation(); togglePageSelect(i, e); } }) : null,
      holder,
      h('div', { class: 'tn', text: String(i + 1) }),
    );
    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/minipdf-page', String(i));
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => item.classList.remove('dragging'));
    item.addEventListener('dragover', (e) => { e.preventDefault(); item.classList.add('drag-over'); });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('drop', async (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      const from = Number(e.dataTransfer.getData('text/minipdf-page'));
      if (Number.isNaN(from) || from === i) return;
      await doMovePage(from, i);
    });
    list.append(item);
    _thumbObs.observe(item);
  });
  body.append(list);
}

function togglePageSelect(i, e = null, inCanvas = false) {
  if (e && e.shiftKey && S.lastSelectedPage >= 0) {
    const a = Math.min(S.lastSelectedPage, i);
    const b = Math.max(S.lastSelectedPage, i);
    for (let k = a; k <= b; k++) S.selectedPages.add(k);
  } else {
    if (S.selectedPages.has(i)) S.selectedPages.delete(i);
    else S.selectedPages.add(i);
  }
  S.lastSelectedPage = i;
  if (inCanvas && S.viewMode === 'canvas' && S.canvasMode === 'organize') openCanvasView('organize');
  else if (S.organize) renderThumbs();
  else viewer.goToPage(i + 1);
}

function updateThumbsActive() {
  const d = active;
  if (!d || S.sidePanel !== 'thumbs') return;
  $$('.thumb-item').forEach((el, i) => el.classList.toggle('active', i === (d.ui.pageIndex || 0)));
}

function renderOutline() {
  const d = active;
  const body = $('#sideBody');
  body.replaceChildren();
  if (!d.outline || !d.outline.length) {
    body.append(h('div', { class: 'empty', html: icon('bookmark', 26) + '<div>这份文档没有书签</div><div class="muted">书签由原文件提供，MiniPDF 不会伪造</div>' }));
    return;
  }
  const tree = h('div', { class: 'tree' });
  const walk = (items, parent, depth) => {
    for (const it of items) {
      const row = h('button', { class: 'tree-row', title: it.title, onclick: () => (it.url ? P.openExternal(it.url) : viewer.goToPage(it.page)) },
        h('span', { class: 'tw', html: it.children.length ? icon('chevronDown', 12) : '' }),
        h('span', { class: 'tt', text: it.title }),
      );
      parent.append(row);
      if (it.children.length) {
        const kids = h('div', { class: 'tree-kids' });
        walk(it.children, kids, depth + 1);
        parent.append(kids);
      }
    }
  };
  walk(d.outline, tree, 0);
  body.append(tree);
}

function renderComments() {
  const d = active;
  if (!d) return;
  if (S.sidePanel !== 'comments') return;
  const body = $('#sideBody');
  body.replaceChildren();

  const bar = h('div', { class: 'cmt-bar' });
  const qInp = h('input', { type: 'search', placeholder: '筛选注释内容…', value: S.commentQuery || '' });
  qInp.addEventListener('input', () => { S.commentQuery = qInp.value; renderCommentsList(wrap, d); });
  const filterSel = h('select', {},
    ...[['all', '全部类型'], ['highlight', '高亮'], ['note', '便签'], ['textbox', '文本'], ['shape', '图形/线条'], ['stamp', '图章'], ['measure', '测距']]
      .map(([v, l]) => h('option', { value: v, text: l, selected: S.commentFilter === v })),
  );
  filterSel.addEventListener('change', () => { S.commentFilter = filterSel.value; renderCommentsList(wrap, d); });
  const sortSel = h('select', {},
    ...[['page', '按页码'], ['ts', '按时间'], ['type', '按类型']]
      .map(([v, l]) => h('option', { value: v, text: l, selected: S.commentSort === v })),
  );
  sortSel.addEventListener('change', () => { S.commentSort = sortSel.value; renderCommentsList(wrap, d); });
  const expBtn = h('button', { class: 'btn small', text: '导出摘要', onclick: exportCommentSummary });
  bar.append(qInp, h('div', { class: 'row' }, filterSel, sortSel), expBtn);

  const wrap = h('div', {});
  body.append(bar, wrap);
  renderCommentsList(wrap, d);
}

function renderCommentsList(host, d) {
  host.replaceChildren();
  const q = (S.commentQuery || '').trim().toLowerCase();
  const f = S.commentFilter || 'all';
  const shapes = new Set(['rect', 'circle', 'arrow', 'line', 'ink']);
  let list = d.annots.filter((a) => {
    if (f !== 'all') {
      if (f === 'shape') { if (!shapes.has(a.type)) return false; }
      else if (a.type !== f) return false;
    }
    if (q && !(String(a.content || '').toLowerCase().includes(q) || labelOf(a.type).includes(q))) return false;
    return true;
  });
  if (S.commentSort === 'ts') list.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  else if (S.commentSort === 'type') list.sort((a, b) => a.type.localeCompare(b.type) || a.page - b.page);
  else list.sort((a, b) => a.page - b.page || (a.ts || 0) - (b.ts || 0));

  if (!list.length) {
    host.append(h('div', { class: 'empty', html: icon('comment', 26) + '<div>没有匹配的注释</div>' }));
    return;
  }
  const listEl = h('div', { class: 'cmt-list' });
  for (const a of list) {
    listEl.append(h('button', {
      class: 'cmt-item' + (viewer.selectedId === a.id ? ' active' : ''),
      onclick: async () => {
        viewer.selectedId = a.id;
        viewer.renderAnnotations();
        viewer.scrollToRect(a.page, a.rects[0]);
        if (!a.inFile && ['note', 'highlight', 'underline', 'strikeout', 'rect', 'circle'].includes(a.type)) {
          const val = await modal({
            title: `编辑${labelOf(a.type)}内容`,
            iconName: 'comment',
            body: h('div', { class: 'field' }, h('textarea', { id: 'cmtEditText' })),
            actions: [{ label: '取消', value: null }, { label: '保存内容', value: 'ok', primary: true }],
            onMount: (m) => { const ta = m.querySelector('#cmtEditText'); ta.value = a.content || ''; setTimeout(() => ta.focus(), 30); },
            collect: (m) => m.querySelector('#cmtEditText').value,
          });
          if (val != null) { a.content = val; markDirty(); renderCommentsList(host, d); viewer.renderAnnotations(); }
        }
      },
      ondblclick: () => deleteAnnot(a.id),
    },
      h('span', { class: 'cmt-swatch', style: { background: a.color || '#ffe14d' } }),
      h('span', { class: 'cmt-body' },
        h('b', { text: `${labelOf(a.type)} · 第 ${a.page} 页${a.inFile ? (a.removable ? ' · 自写已存' : ' · 文件内') : ''}` }),
        h('span', { text: a.content ? truncate(a.content, 42) : a.type === 'sign' ? '签名' : a.type === 'image' ? '图片' : '（无文字）' }),
        h('em', { text: `${a.author || '我'} · ${fmtDate(a.ts)}` })),
    ));
  }
  host.append(listEl, h('div', { class: 'search-sum', text: `共 ${list.length} 条 · 单击定位/编辑，双击删除` }));
}

async function exportCommentSummary() {
  const d = active;
  if (!d || !d.annots.length) return toast('当前文档没有可导出的注释', 'err');
  const lines = [`# ${d.name} 注释摘要（共 ${d.annots.length} 条）`, ''];
  d.annots.slice().sort((a, b) => a.page - b.page).forEach((a, i) => {
    lines.push(`${i + 1}. [第 ${a.page} 页] ${labelOf(a.type)} (${a.author || '我'})：${a.content || '（无文字）'}`);
  });
  const path = await P.saveFileDialog({ title: '导出注释摘要', defaultName: d.name.replace(/\.pdf$/i, '') + '_注释摘要.txt', filters: [{ name: '文本文件', extensions: ['txt'] }] });
  if (!path) return;
  const r = await P.writeFile(path, new TextEncoder().encode(lines.join('\n')), { addRecent: false });
  if (r.ok) toast('注释摘要已导出', 'ok');
  else toast('导出失败：' + r.error, 'err');
}

function renderAttach() {
  const d = active;
  const body = $('#sideBody');
  body.replaceChildren();
  if (!d.attachments.length) {
    body.append(h('div', { class: 'empty', html: icon('attach', 26) + '<div>没有附件</div>' }));
    return;
  }
  for (const a of d.attachments) {
    body.append(h('button', { class: 'attach-item', onclick: () => exportAttachment(a) },
      h('span', { html: icon('attach', 18) }),
      h('span', { class: 'ai' }, h('b', { text: a.name }), h('span', { text: fmtBytes(a.size) })),
      h('span', { html: icon('download', 15) }),
    ));
  }
}

async function exportAttachment(a) {
  const path = await P.saveFileDialog({ title: '导出附件', defaultName: a.name });
  if (!path) return;
  const r = await P.writeFile(path, a.content, { addRecent: false });
  if (r.ok) toast('附件已导出：' + a.name, 'ok');
  else toast('导出失败：' + r.error, 'err');
}

function renderSearchPanel() {
  const body = $('#sideBody');
  body.replaceChildren();
  const input = h('input', { placeholder: '输入要查找的文字', value: S.lastQuery || '', spellcheck: 'false' });
  const caseChk = h('input', { type: 'checkbox' });
  const box = h('div', { class: 'search-box' },
    h('div', { class: 'row' }, input, h('button', { class: 'btn small primary', text: '查找', onclick: () => runSearch(input.value, caseChk.checked) })),
    h('div', { class: 'opt' }, h('label', {}, caseChk, '区分大小写'), h('span', { class: 'muted', text: '整篇搜索，结果按页列出' })),
  );
  body.append(box);
  const results = h('div', {});
  body.append(results);
  const d = active;
  if (d && d.searchHits.length) {
    renderHits(results, d);
  } else {
    results.append(h('div', { class: 'empty', html: icon('search', 24) + '<div>输入关键词后回车</div>' }));
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runSearch(input.value, caseChk.checked);
  });
  setTimeout(() => input.focus(), 30);
}

function renderHits(box, d) {
  box.replaceChildren();
  box.append(h('div', { class: 'search-sum', text: `找到 ${d.searchHits.length} 处匹配` }));
  const list = h('div', { class: 'hit-list' });
  d.searchHits.slice(0, 400).forEach((hit, i) => {
    list.append(h('button', {
      class: 'hit-item' + (i === d.currentHit ? ' active' : ''),
      onclick: () => gotoHit(i),
    },
      h('div', { class: 'hp', text: `第 ${hit.page} 页` }),
      h('div', { class: 'hs', text: hit.snippet }),
    ));
  });
  box.append(list);
}

function buildPageSearchIndex(tc) {
  const parts = [];
  const items = [];
  let len = 0;
  for (let i = 0; i < tc.items.length; i++) {
    const it = tc.items[i];
    if (!it.str) continue;
    const start = len;
    parts.push(it.str);
    len += it.str.length;
    items.push({ start, end: len, str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height || 10 });
    if (it.hasEOL) { parts.push('\n'); len += 1; }
  }
  const text = parts.join('');
  return { text, lower: text.toLowerCase(), items };
}

async function runSearch(query, caseSensitive = false) {
  const d = active;
  if (!d) return;
  query = (query || '').trim();
  S.lastQuery = query;
  if (!query) {
    d.searchHits = [];
    d.currentHit = -1;
    viewer.renderSearchHits();
    renderSidebar();
    return;
  }
  const body = $('#sideBody');
  const status = h('div', { class: 'search-sum', text: '正在搜索…' });
  body.append(status);
  d.searchHits = [];
  d.currentHit = -1;
  if (!d.searchIndex) d.searchIndex = new Map();
  const needle = caseSensitive ? query : query.toLowerCase();
  for (let p = 1; p <= d.numPages; p++) {
    let pageIdx = d.searchIndex.get(p);
    if (!pageIdx) {
      const tc = await getTextContent(d.pdf, p);
      pageIdx = buildPageSearchIndex(tc);
      d.searchIndex.set(p, pageIdx);
    }
    const { text, lower, items } = pageIdx;
    const hay = caseSensitive ? text : lower;
    const nItems = items.length;
    let from = 0;
    let cursor = 0;
    while (from <= hay.length) {
      const idx = hay.indexOf(needle, from);
      if (idx < 0) break;
      const end = idx + needle.length;
      while (cursor < nItems && items[cursor].end <= idx) cursor++;
      const rects = [];
      for (let j = cursor; j < nItems; j++) {
        const item = items[j];
        if (item.start >= end) break;
        const s = Math.max(0, idx - item.start);
        const e = Math.min(item.str.length, end - item.start);
        if (e <= s) continue;
        const x1 = item.x + (item.w * s) / item.str.length;
        const x2 = item.x + (item.w * e) / item.str.length;
        rects.push([x1, item.y, x2, item.y + item.h]);
      }
      if (rects.length) {
        d.searchHits.push({
          page: p,
          rects,
          snippet: text.slice(Math.max(0, idx - 26), Math.min(text.length, end + 30)).replace(/\s+/g, ' '),
          index: d.searchHits.length,
        });
      }
      from = end;
      if (d.searchHits.length > 2500) break;
    }
  }
  d.currentHit = d.searchHits.length ? 0 : -1;
  viewer.renderSearchHits();
  renderSidebar();
  if (d.searchHits.length) gotoHit(0);
  else toast('没有找到「' + query + '」', 'err');
}

function gotoHit(i) {
  const d = active;
  if (!d || !d.searchHits.length) return;
  d.currentHit = (i + d.searchHits.length) % d.searchHits.length;
  const hit = d.searchHits[d.currentHit];
  viewer.renderSearchHits();
  viewer.scrollToRect(hit.page, hit.rects[0]);
  renderSidebar();
  $('#pageChip').classList.remove('hidden');
  $('#pageChip').textContent = `第 ${hit.page} 页 · 第 ${d.currentHit + 1} / ${d.searchHits.length} 处`;
  clearTimeout(S._chipT);
  S._chipT = setTimeout(() => $('#pageChip').classList.add('hidden'), 1600);
}

function renderProps() {
  const d = active;
  const body = $('#sideBody');
  body.replaceChildren();
  if (!d) return;
  const info = d.meta || {};
  const rows = [
    ['文件名', d.name],
    ['页数', String(d.numPages)],
    ['页面尺寸', d.pages[0] ? `${Math.round(d.pages[0].w)} × ${Math.round(d.pages[0].h)} pt` : '—'],
    ['文件大小', fmtBytes(d.bytes.length)],
    ['标题', info.Title || '—'],
    ['作者', info.Author || '—'],
    ['主题', info.Subject || '—'],
    ['关键词', info.Keywords || '—'],
    ['创建工具', info.Creator || '—'],
    ['生成工具', info.Producer || '—'],
    ['创建时间', info.CreationDate ? formatPdfDate(info.CreationDate) : '—'],
    ['修改时间', info.ModDate ? formatPdfDate(info.ModDate) : '—'],
    ['文件路径', d.path || '（尚未保存到磁盘）'],
    ['注释', `${d.annots.length} 条（本次会话）`],
  ];
  const wrap = h('div', { class: 'props' });
  wrap.append(h('h3', { text: '文档' }));
  for (const [k, v] of rows) {
    wrap.append(h('div', { class: 'prop-row' }, h('span', { class: 'k', text: k }), h('span', { class: 'v', text: v || '—' })));
  }
  body.append(wrap);
}

function formatPdfDate(s) {
  const m = /D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?/.exec(String(s));
  if (!m) return String(s);
  return `${m[1]}-${m[2]}-${m[3]} ${m[4] || '00'}:${m[5] || '00'}`;
}

/* ────────────────────────────────────────────────────────────
   注释模型
   ──────────────────────────────────────────────────────────── */
function toPdfAction(fn) {
  try { fn(); } catch (e) { console.error(e); toast('操作失败：' + e.message, 'err'); }
}

function createAnnot(partial) {
  const d = active;
  if (!d) return;
  pushSnapshot();
  const a = {
    id: uid(), author: '我', ts: Date.now(), inFile: false,
    ...partial,
  };
  if (a.type === 'freetext') a.type = 'textbox';
  if (a.type === 'textbox') {
    for (const [k, v] of Object.entries(S.textStyle || {})) if (a[k] === undefined) a[k] = v;
    if (a.fontSize == null) a.fontSize = S.fontSize;
  }
  d.annots.push(a);
  markDirty();
  viewer.renderAnnotations();
  renderComments();
  if (a.type === 'textbox') {
    setTimeout(() => {
      const el = document.querySelector(`.annot[data-id="${a.id}"]`);
      if (el) viewer.enterTextEdit(el, true);
    }, 60);
  }
  if (a.type === 'note' && !S.silentNote && !a.content) {
    promptNote(a);
  }
  return a;
}

async function promptNote(a) {
  const val = await modal({
    title: '便签内容',
    iconName: 'note',
    body: h('div', { class: 'field' }, h('textarea', { placeholder: '写点什么…', id: 'noteText' }), h('span', { class: 'hint', text: '保存后作为 PDF 注释写入文件，其他阅读器也能看到' })),
    actions: [{ label: '取消', value: null }, { label: '添加', value: 'ok', primary: true }],
    onMount: (m) => setTimeout(() => m.querySelector('#noteText')?.focus(), 40),
    collect: (m) => m.querySelector('#noteText').value,
  });
  if (val == null) {
    // 取消：撤掉刚建的便签
    deleteAnnot(a.id, { silent: true });
    return;
  }
  a.content = val;
  markDirty();
  renderComments();
  viewer.renderAnnotations();
}

async function deleteAnnot(id, { silent = false } = {}) {
  const d = active;
  if (!d) return;
  const idx = d.annots.findIndex((a) => a.id === id);
  if (idx < 0) return;
  const a = d.annots[idx];
  if (a.inFile && a.removable === false) {
    toast('这条注释由其他程序写入，MiniPDF 暂不支持删除', 'err');
    return;
  }
  pushSnapshot();
  d.annots.splice(idx, 1);
  if (viewer.selectedId === id) viewer.selectedId = null;
  markDirty();
  if (a.inFile) {
    // 已经写进文件的注释：从字节里真正摘掉，再重绘，避免"列表删了页面还在"
    try {
      const bytes = await ops.savePdf(d.bytes, [], {}, { removed: [{ page: a.page, nm: a.id }] });
      d.bytes = new Uint8Array(bytes);
      await reloadDoc(d);
    } catch (err) {
      toast('删除已写入的注释失败：' + err.message, 'err');
      return;
    }
  }
  viewer.renderAnnotations();
  renderComments();
  if (!silent) toast('已删除注释');
}

/* ────────────────────────────────────────────────────────────
   工具栏 / 工具面板
   ──────────────────────────────────────────────────────────── */
function setTool(tool) {
  S.tool = tool;
  viewer.setTool(tool);
  $$('#toolModes .tb-icon').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  $$('#annotBar button[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  updateAnnotBar();
  openToolPanel(S.panelTool);
  refreshSubbar();
}

/** 改字号：同步默认样式并作用在选中的文本框上，重算高度并重绘 */
function applyFontSize() {
  if (S.textStyle) S.textStyle.fontSize = S.fontSize;
  const d = active;
  if (!d) return;
  const a = d.annots.find((x) => x.id === viewer.selectedId && x.type === 'textbox');
  if (!a) return;
  a.fontSize = S.fontSize;
  markDirty();
  viewer.syncTextboxHeights();
  viewer.repaintTextBoxes();
}

function updateAnnotBar() {  const bar = $('#annotBar');
  const show = !!active && S.viewMode === 'doc' && (S.barPinned || S.tool !== 'select');
  bar.classList.toggle('hidden', !show);
}

const ANNOT_ICON_MAP = {
  highlight: 'highlight', underline: 'underline', strikeout: 'strike', note: 'note',
  textbox: 'text', ink: 'pen', eraser: 'eraser', rect: 'square', circle: 'circle',
  line: 'minus', arrow: 'arrow', stamp: 'stamp', sign: 'signature',
};

function renderAnnotBar() {
  const bar = $('#annotBar');
  const tools = [
    ['annotate', 'highlight', '高亮'],
    ['annotate', 'underline', '下划线'],
    ['annotate', 'strikeout', '删除线'],
    ['annotate', 'note', '便签'],
    ['annotate', 'textbox', '文本框'],
    ['annotate', 'ink', '手绘'],
    ['annotate', 'eraser', '橡皮擦'],
    ['annotate', 'rect', '矩形'],
    ['annotate', 'circle', '椭圆'],
    ['annotate', 'line', '直线'],
    ['annotate', 'arrow', '箭头'],
    ['stamp', 'stamp', '图章'],
    ['annotate', 'sign', '签名'],
  ];
  bar.replaceChildren();
  bar.append(h('span', { class: 'bar-label', text: '注释' }));
  for (const [, t, name] of tools) {
    bar.append(h('button', { dataset: { tool: t }, title: name, html: icon(ANNOT_ICON_MAP[t] || 'info', 17), onclick: () => handleToolButton(t) }));
  }
  bar.append(h('span', { class: 'bar-sep' }));
  bar.append(h('button', { dataset: { tool: 'select' }, title: '选择', html: icon('cursor', 17), onclick: () => setTool('select') }));
  updateAnnotBar();
}

async function handleToolButton(tool) {
  if (tool === 'sign' && !S.lastSignature) {
    const sig = await pickSignature();
    if (!sig) return;
  }
  if (tool === 'image') {
    const img = await pickImage();
    if (!img) return;
    S.pendingImage = img;
  }
  setTool(tool);
  openToolPanel(tool === 'sign' ? 'fill' : 'annotate');
}

const TOOL_LIST = [
  ['create', 'filePlus', '创建 PDF', '空白 / 图片 / 纯文本'],
  ['combine', 'merge', '合并文件', '全画布编排多份 PDF'],
  ['compare', 'compare', '比较文件', '并排文本与像素差异'],
  ['organize', 'pages', '组织页面', '旋转、排序、插入、裁剪'],
  ['annotate', 'highlight', '注释', '高亮、图形、图章、橡皮'],
  ['fill', 'signature', '填写和签名', '快捷标记 / 表单 / 签名'],
  ['forms', 'form', '准备表单', '添加 AcroForm 字段'],
  ['edit', 'text', '编辑', '添加文字、图片与签名'],
  ['textprops', 'bold', '文字格式', '字体、字号、颜色、对齐'],
  ['objprops', 'image', '图片格式', '翻转、旋转、裁剪、替换'],
  ['stamp', 'stamp', '图章', '已批准 / 机密 / 自定义'],
  ['watermark', 'watermark', '水印 / 页眉 / 背景 / 贝茨', '文字水印、页码与背景'],
  ['measure', 'ruler', '测量', '拖拽测距（mm/cm/in/pt）'],
  ['export', 'download', '导出', '图片或纯文本'],
  ['compress', 'compress', '优化 PDF', '重采样降低体积'],
  ['redact', 'redact', '修订与清理', '真修订与元数据清理'],
  ['insert', 'extract', '插入 / 提取', '从别的 PDF 拼页'],
  ['split', 'split', '拆分', '按固定页数拆成多份'],
  ['props', 'info', '文档属性', '元数据与页尺寸'],
  ['protect', 'lock', '保护', '加密（未实现）'],
];

function renderToolsGrid() {
  const grid = $('#toolsGrid');
  grid.replaceChildren();
  const wrap = h('div', { class: 'tool-grid' });
  for (const [key, ic, name, desc] of TOOL_LIST) {
    const soon = key === 'protect';
    wrap.append(h('button', {
      class: 'tool-card' + (soon ? ' soon' : ''),
      onclick: () => (soon ? toast('加密写回需要专用加密库，当前版本未实现', 'err') : openToolPanel(key)),
    },
      h('span', { html: icon(ic, 21) }),
      h('b', { text: name }),
      h('span', { text: desc }),
    ));
  }
  grid.append(wrap);
  grid.append(h('div', { class: 'tools-foot', style: { padding: '14px 2px 0', fontSize: '11px' } },
    h('div', { class: 'muted', text: '所有工具都在本机运行，不上传文件。' })));
}

function openToolPanel(key) {
  if (!S.toolsOpen) {
    S.toolsOpen = true;
    $('#toolsPanel').classList.remove('collapsed');
  }
  S.panelTool = key;
  refreshSubbar();
  const grid = $('#toolsGrid');
  grid.replaceChildren();
  if (!key) {
    renderToolsGrid();
    return;
  }
  const meta = TOOL_LIST.find((t) => t[0] === key) || ['', 'wrench', key, ''];
  const head = h('div', { class: 'tphead' },
    h('button', { class: 'mini-btn', html: icon('chevronLeft', 15), onclick: () => openToolPanel(null), title: '返回所有工具' }),
    h('span', { html: icon(meta[1], 17) }),
    h('b', { text: meta[2] }),
  );
  const body = h('div', { class: 'tpbody' });
  grid.append(head, body);
  const d = active;

  if (key === 'textprops') {
    panels().buildTextPanel(body);
  } else if (key === 'objprops') {
    panels().buildObjPanel(body);
  } else if (key === 'measure') {
    panels().buildMeasurePanel(body);
  } else if (key === 'stamp') {
    panels().buildStampPanel(body);
  } else if (key === 'create' || key === 'combine' || key === 'compare') {
    openCanvasView(key);
    return;
  } else if (key === 'forms') {
    panels().buildFormsPanel(body, { onCommitNewFields: commitNewFields, onClearForm: clearFormValues, onExportFormJson: exportFormJson, onImportFormJson: importFormJson });
  } else if (key === 'watermark') {
    panels().buildWatermarkPanel(body);
  } else if (key === 'annotate') {
    body.append(h('p', { text: '选一种注释工具，然后在页面上操作。选中文本后点高亮会自动吸附到文字行。' }));
    const chips = h('div', { class: 'chips' });
    for (const [t, name] of [['highlight', '高亮'], ['underline', '下划线'], ['strikeout', '删除线'], ['note', '便签'], ['textbox', '文本框'], ['ink', '手绘'], ['rect', '矩形'], ['circle', '椭圆'], ['arrow', '箭头'], ['stamp', '图章'], ['select', '选择']]) {
      chips.append(h('button', { class: 'chip' + (S.tool === t ? ' active' : ''), text: name, onclick: () => setTool(t) }));
    }
    body.append(chips);
    body.append(h('div', { class: 'hr' }));
    body.append(h('div', { class: 'field' }, h('span', { text: '颜色' }), colorSwatches()));
    const swChips = h('div', { class: 'chips' });
    for (const w of [1, 2, 4, 6]) {
      swChips.append(h('button', {
        class: 'chip' + (S.strokeWidth === w ? ' active' : ''), text: `${w}pt`,
        onclick: () => { S.strokeWidth = w; openToolPanel('annotate'); },
      }));
    }
    body.append(h('label', { class: 'fld' }, '线条粗细', swChips));
    body.append(h('p', { class: 'muted', text: '提示：高亮 / 下划线 / 删除线 会写成标准 PDF 注释；文本框与签名会栅格化后写入页面内容，保证中文与打印效果一致。' }));
  } else if (key === 'organize') {
    body.append(h('p', { text: '在左侧缩略图里勾选页面，或用 Ctrl / Shift 多选，然后执行操作。也可以拖动缩略图直接改顺序。' }));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '全选', onclick: () => { d && d.pages.forEach((_, i) => S.selectedPages.add(i)); S.organize = true; renderThumbs(); } }),
      h('button', { class: 'btn small', text: '清空', onclick: () => { S.selectedPages.clear(); renderThumbs(); } }),
      h('span', { class: 'muted', text: `${S.selectedPages.size} 页` }),
    ));
    body.append(h('div', { class: 'hr' }));
    const rot = h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '↺ 左转 90°', onclick: () => rotateSelected(-90) }),
      h('button', { class: 'btn small', text: '↻ 右转 90°', onclick: () => rotateSelected(90) }),
    );
    body.append(rot);
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '旋转当前页', onclick: () => rotateSelected(90, true) }),
      h('button', { class: 'btn small', text: '删除当前页', onclick: () => deleteSelected(true) }),
    ));
    body.append(h('div', { class: 'hr' }));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '提取所选为新文件', onclick: extractSelected }),
      h('button', { class: 'btn small', text: '插入 PDF…', onclick: insertPdf }),
    ));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '裁剪页面…', onclick: cropPagesPrompt }),
      h('button', { class: 'btn small', text: '替换当前页…', onclick: replaceCurrentPage }),
    ));
    body.append(h('p', { class: 'muted', text: '这些操作会直接重写 PDF 页面树，可用 Ctrl+Z 撤销（会话内保留 12 步）。' }));
  } else if (key === 'fill') {
    body.append(h('p', { text: '表单字段会以蓝色输入框覆盖显示，改完保存即可写回原字段。签名支持手写与图片。' }));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small primary', text: '手写签名…', onclick: async () => { const s = await pickSignature(); if (s) { setTool('sign'); toast('在页面上点一下放置签名'); } } }),
      h('button', { class: 'btn small', text: '放置图片…', onclick: async () => { const im = await pickImage(); if (im) { S.pendingImage = im; setTool('image'); toast('在页面上点一下放置图片'); } } }),
    ));
    body.append(h('p', { class: 'muted', text: '选好签名或图片后，在页面上点一下放置；可在选择工具下拖动位置，Delete 删除。' }));
    body.append(h('div', { class: 'hr' }));
    body.append(h('div', { class: 'kv' }, h('span', { text: '本次已填写字段' }), h('b', { text: String(d ? Object.keys(d.fields).length : 0) })));
  } else if (key === 'export') {
    body.append(h('p', { text: '把当前文档导出为图片或纯文本。图片按 150 DPI 渲染，逐页保存到一个文件夹。' }));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '导出 PNG 图片…', onclick: exportImages }),
      h('button', { class: 'btn small', text: '导出纯文本…', onclick: exportText }),
    ));
    body.append(h('div', { class: 'hr' }));
    body.append(h('button', { class: 'btn small', text: '导出页面为单个 PDF…', onclick: extractSelected }));
  } else if (key === 'compress') {
    const dpi = h('input', { type: 'number', value: '110', min: '60', max: '300', style: { width: '80px' } });
    const q = h('select', {}, h('option', { value: '0.5', text: '低（更小）' }), h('option', { value: '0.68', text: '中', selected: true }), h('option', { value: '0.82', text: '高' }));
    body.append(h('p', { text: '把每页重新采样为 JPEG 再组装成新 PDF。适合扫描件与图片型文档；文字型文档会失去可选中文本。' }));
    body.append(h('div', { class: 'row' }, h('label', { class: 'fld' }, '分辨率 DPI', dpi), h('label', { class: 'fld' }, '画质', q)));
    body.append(h('button', { class: 'btn primary', text: '压缩并另存为…', onclick: () => compressPdf(Number(dpi.value), Number(q.value)) }));
  } else if (key === 'redact') {
    body.append(h('p', { text: '先用「修订」工具框选要抹掉的内容，再应用。应用时受影响页会被栅格化，框内像素变黑，底层文字与矢量一并消失。' }));
    body.append(h('div', { class: 'kv' }, h('span', { text: '待修订区域' }), h('b', { text: String(d ? d.redacts.length : 0) })));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '框选工具', onclick: () => setTool('redact') }),
      h('button', { class: 'btn small', text: '清除全部', onclick: () => { if (!d) return; d.redacts = []; viewer.renderAnnotations(); openToolPanel('redact'); } }),
    ));
    body.append(h('button', { class: 'btn danger', text: '应用修订并另存为…', onclick: applyRedaction }));
    body.append(h('div', { class: 'hr' }));
    body.append(h('button', { class: 'btn small', text: '清理文档元数据 / 注释…', onclick: sanitizeDocPrompt }));
    body.append(h('p', { class: 'muted', text: '注意：栅格化不可逆，建议先另存副本。' }));
  } else if (key === 'merge') {
    body.append(h('p', { text: '选择多份 PDF，按选择顺序追加到当前文档末尾，然后另存为新文件。' }));
    body.append(h('button', { class: 'btn primary', text: '选择要合并的 PDF…', onclick: mergePdfs }));
  } else if (key === 'insert') {
    body.append(h('p', { text: '把另一份 PDF 的全部页面插入到当前页之后，或提取当前所选页面为新文件。' }));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '插入 PDF…', onclick: insertPdf }),
      h('button', { class: 'btn small', text: '提取所选…', onclick: extractSelected }),
    ));
  } else if (key === 'split') {
    const n = h('input', { type: 'number', value: '1', min: '1', max: '200', style: { width: '80px' } });
    body.append(h('p', { text: '按固定页数把文档拆成多份，保存到指定文件夹。' }));
    body.append(h('label', { class: 'fld' }, '每份页数', n));
    body.append(h('button', { class: 'btn primary', text: '拆分并保存…', onclick: () => splitPdf(Number(n.value)) }));
  } else if (key === 'edit') {
    body.append(h('p', { text: 'PDF 没有「重排文本」的概念，这里的编辑是覆盖式添加：文字以位图写进页面，中文不乱码、打印位置一致，但不会删掉底下的原文。' }));
    const chips = h('div', { class: 'chips' });
    for (const s of [10, 12, 14, 18, 24]) {
      chips.append(h('button', {
        class: 'chip' + (S.fontSize === s ? ' active' : ''), text: s + 'pt',
        onclick: () => { S.fontSize = s; applyFontSize(); openToolPanel('edit'); },
      }));
    }
    body.append(h('label', { class: 'fld' }, '字号', chips));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small primary', text: '添加文本', onclick: () => { setTool('textbox'); toast('在页面上点一下，直接打字'); } }),
      h('button', { class: 'btn small', text: '添加图片', onclick: async () => { const im = await pickImage(); if (im) { S.pendingImage = im; setTool('image'); toast('在页面上点一下放置图片'); } } }),
    ));
    body.append(h('div', { class: 'row' },
      h('button', { class: 'btn small', text: '手写签名', onclick: async () => { const s = await pickSignature(); if (s) { setTool('sign'); toast('在页面上点一下放置签名'); } } }),
    ));
    const tbSel = d ? d.annots.find((x) => x.id === viewer.selectedId && x.type === 'textbox') : null;
    if (tbSel) {
      const wInput = h('input', {
        type: 'number', min: '60', max: '560', step: '10',
        value: String(Math.round(tbSel.rects[0][2] - tbSel.rects[0][0])),
        style: { width: '86px' },
      });
      wInput.addEventListener('change', () => {
        const v = clamp(Number(wInput.value) || 190, 60, 560);
        tbSel.rects[0][2] = Math.min(tbSel.rects[0][0] + v, (d.pages[tbSel.page - 1]?.w || 595) - 4);
        markDirty();
        viewer.renderAnnotations();
        setTimeout(() => viewer.syncTextboxHeights(), 40);
      });
      body.append(h('label', { class: 'fld' }, '选中文本框的宽度（pt）', wInput));
    }
    body.append(h('div', { class: 'hr' }));
    const erase = h('input', { type: 'checkbox' });
    erase.checked = S.eraseUnder !== false;
    erase.addEventListener('change', () => {
      S.eraseUnder = erase.checked;
      const a = active?.annots.find((x) => x.id === viewer.selectedId && x.type === 'textbox');
      if (a) { a.erase = erase.checked; markDirty(); viewer.renderAnnotations(); }
      toast(erase.checked ? '文本框会盖住底下的原文（白底）' : '文本框透明，底下的原文会透出来');
    });
    body.append(h('label', { class: 'fld row', style: { alignItems: 'center', gap: '8px', flexDirection: 'row' } },
      erase, h('span', { text: '盖住底下的原文（白底）' })));
    body.append(h('p', { class: 'muted', style: { fontSize: '11.5px' }, text: '选择工具下：点文字框可直接改字，拖动可挪位置，方向键微调，Delete 删除。保存后文字变成页面内容，不再能改。' }));
  } else if (key === 'props') {
    if (!d) { body.append(h('p', { text: '未打开文档' })); return; }
    const title = h('input', { type: 'text', value: d.meta.Title || '' });
    const author = h('input', { type: 'text', value: d.meta.Author || '' });
    const subject = h('input', { type: 'text', value: d.meta.Subject || '' });
    const keywords = h('input', { type: 'text', value: d.meta.Keywords || '' });
    body.append(h('label', { class: 'fld' }, '标题', title), h('label', { class: 'fld' }, '作者', author), h('label', { class: 'fld' }, '主题', subject), h('label', { class: 'fld' }, '关键词（逗号分隔）', keywords));
    body.append(h('button', { class: 'btn primary', text: '写入元数据', onclick: async () => {
      try {
        pushSnapshot();
        d.bytes = await ops.setMetadata(d.bytes, { title: title.value, author: author.value, subject: subject.value, keywords: keywords.value });
        d.dirty = true;
        await reloadDoc(d);
        toast('元数据已写入', 'ok');
      } catch (e) { toast('写入失败：' + e.message, 'err'); }
    } }));
    body.append(h('div', { class: 'hr' }));
    body.append(h('div', { class: 'kv' }, h('span', { text: '页数' }), h('b', { text: String(d.numPages) })),
      h('div', { class: 'kv' }, h('span', { text: '文件大小' }), h('b', { text: fmtBytes(d.bytes.length) })));
  } else if (key === 'protect') {
    body.append(h('p', { text: 'Acrobat 的「保护」使用 RC4 / AES 加密内容流。pdf-lib 不提供加密写入，因此本版本没有实现，也不做假的「密码壳」。' }));
    body.append(h('p', { class: 'muted', text: '如果要发给别人前加密，可以先用系统自带或其他工具加密码，再用 MiniPDF 阅读。' }));
  } else {
    body.append(h('p', { text: '这个工具还没有接线。' }));
  }
}

function colorSwatches() {
  const wrap = h('div', { class: 'swatches' });
  for (const c of PALETTE) {
    wrap.append(h('button', {
      class: 'sw' + (S.color === c ? ' active' : ''),
      style: { background: c },
      title: c,
      onclick: () => { S.color = c; openToolPanel(S.panelTool); },
    }));
  }
  return wrap;
}

/* ────────────────────────────────────────────────────────────
   页面操作
   ──────────────────────────────────────────────────────────── */
async function doMovePage(from, to) {
  const d = active;
  if (!d) return;
  try {
    pushSnapshot();
    const bytes = await ops.movePage(d.bytes, from, to);
    if (!bytes) return;
    d.bytes = bytes;
    d.dirty = true;
    remapAnnots(d, (p) => {
      if (p - 1 === from) return to + 1;
      if (from < to && p - 1 > from && p - 1 <= to) return p - 1;
      if (from > to && p - 1 >= to && p - 1 < from) return p + 1;
      return p;
    });
    await reloadDoc(d);
    toast(`第 ${from + 1} 页移动到第 ${to + 1} 页`, 'ok');
  } catch (e) { toast('移动失败：' + e.message, 'err'); }
}

function remapAnnots(d, fn) {
  for (const a of d.annots) a.page = fn(a.page);
  for (const r of d.redacts) r.page = fn(r.page);
}

async function rotateSelected(delta, currentOnly = false) {
  const d = active;
  if (!d) return;
  const idx = currentOnly || !S.selectedPages.size ? [viewer.currentIndex()] : [...S.selectedPages];
  try {
    pushSnapshot();
    d.bytes = await ops.rotatePages(d.bytes, idx, delta);
    d.dirty = true;
    await reloadDoc(d);
    viewer.goToPage(idx[0] + 1, { instant: true });
    toast(`已旋转 ${idx.length} 页`, 'ok');
  } catch (e) { toast('旋转失败：' + e.message, 'err'); }
}

async function deleteSelected(currentOnly = false) {
  const d = active;
  if (!d) return;
  const idx = currentOnly || !S.selectedPages.size ? [viewer.currentIndex()] : [...S.selectedPages];
  if (idx.length >= d.numPages) return toast('不能删除全部页面', 'err');
  const ok = await modal({
    title: '删除页面',
    iconName: 'trash',
    body: h('p', { text: `将删除第 ${idx.map((i) => i + 1).join('、')} 页（共 ${idx.length} 页）。此操作会重写文件，可用 Ctrl+Z 撤销。` }),
    actions: [{ label: '取消', value: null }, { label: '删除', value: 'ok', primary: true }],
  });
  if (!ok) return;
  try {
    pushSnapshot();
    d.bytes = await ops.deletePages(d.bytes, idx);
    d.dirty = true;
    const set = new Set(idx.map((i) => i + 1));
    d.annots = d.annots.filter((a) => !set.has(a.page));
    d.redacts = d.redacts.filter((r) => !set.has(r.page));
    remapAnnots(d, (p) => p - idx.filter((i) => i + 1 < p).length);
    S.selectedPages.clear();
    await reloadDoc(d);
    toast(`已删除 ${idx.length} 页`, 'ok');
  } catch (e) { toast('删除失败：' + e.message, 'err'); }
}

async function replaceCurrentPage() {
  const d = active;
  if (!d) return;
  const files = await P.openPdf({ title: '选择用于替换当前页的 PDF' });
  if (!files || !files.length) return;
  try {
    pushSnapshot();
    const cur = viewer.currentIndex();
    d.bytes = await ops.replacePage(d.bytes, cur, new Uint8Array(files[0].data), 0);
    d.dirty = true;
    await reloadDoc(d);
    viewer.goToPage(cur + 1, { instant: true });
    toast(`已替换第 ${cur + 1} 页`, 'ok');
  } catch (e) { toast('替换失败：' + e.message, 'err'); }
}

async function cropPagesPrompt() {
  const d = active;
  if (!d) return;
  const idx = S.selectedPages.size ? [...S.selectedPages] : [viewer.currentIndex()];
  const inputs = {};
  const rows = h('div', { class: 'crop-rows' });
  for (const [k, label] of [['l', '左'], ['r', '右'], ['t', '上'], ['b', '下']]) {
    const inp = h('input', { type: 'number', min: '0', max: '300', step: '2', value: '18' });
    inputs[k] = inp;
    rows.append(h('label', { class: 'fld' }, `${label}边距裁掉（pt）`, inp));
  }
  const m = await modal({
    title: `裁剪页面（共 ${idx.length} 页）`,
    iconName: 'crop',
    body: rows,
    actions: [{ label: '取消', value: null }, { label: '应用裁剪', value: 'ok', primary: true }],
    collect: () => ({
      l: Number(inputs.l.value) || 0, r: Number(inputs.r.value) || 0,
      t: Number(inputs.t.value) || 0, b: Number(inputs.b.value) || 0,
    }),
  });
  if (!m) return;
  try {
    pushSnapshot();
    d.bytes = await ops.cropPdfPages(d.bytes, idx, m);
    d.dirty = true;
    await reloadDoc(d);
    toast(`已裁剪 ${idx.length} 页`, 'ok');
  } catch (e) { toast('裁剪失败：' + e.message, 'err'); }
}

function selectPageRange(kind) {
  const d = active;
  if (!d) return;
  S.selectedPages.clear();
  d.pages.forEach((p, i) => {
    if (kind === 'all') S.selectedPages.add(i);
    else if (kind === 'even' && (i + 1) % 2 === 0) S.selectedPages.add(i);
    else if (kind === 'odd' && (i + 1) % 2 === 1) S.selectedPages.add(i);
    else if (kind === 'land' && p.w > p.h) S.selectedPages.add(i);
    else if (kind === 'port' && p.h >= p.w) S.selectedPages.add(i);
  });
  S.organize = true;
  if (S.viewMode === 'canvas' && S.canvasMode === 'organize') openCanvasView('organize');
  else renderThumbs();
}

async function insertBlankCurrent() {
  const d = active;
  if (!d) return;
  try {
    pushSnapshot();
    const at = viewer.currentIndex() + 1;
    d.bytes = await ops.insertBlankPage(d.bytes, at);
    d.dirty = true;
    remapAnnots(d, (p) => (p > at ? p + 1 : p));
    await reloadDoc(d);
    if (S.viewMode === 'canvas' && S.canvasMode === 'organize') openCanvasView('organize');
    toast('已插入空白页', 'ok');
  } catch (e) { toast('插入失败：' + e.message, 'err'); }
}

async function sanitizeDocPrompt() {
  const d = active;
  if (!d) return;
  const clearMeta = h('input', { type: 'checkbox', checked: true });
  const clearAnnots = h('input', { type: 'checkbox' });
  const body = h('div', {},
    h('label', { class: 'chk' }, clearMeta, h('span', { text: '清空文档元数据（标题 / 作者 / 主题 / 关键词 / 创建工具 / XMP）' })),
    h('label', { class: 'chk', style: { marginTop: '8px' } }, clearAnnots, h('span', { text: '移除全部 PDF 注释（/Annots）' })),
  );
  const res = await modal({
    title: '清理文档', iconName: 'broom', body,
    actions: [{ label: '取消', value: null }, { label: '清理并另存为…', value: 'ok', primary: true }],
    collect: () => ({ clearMeta: clearMeta.checked, clearAnnots: clearAnnots.checked }),
  });
  if (!res) return;
  try {
    const bytes = await ops.sanitizePdf(d.bytes, res);
    const path = await P.savePdfDialog(d.name.replace(/\.pdf$/i, '') + ' - 已清理.pdf');
    if (!path) return;
    await P.writeFile(path, bytes);
    toast('文档已清理并另存', 'ok');
    await openPath(path);
  } catch (e) { toast('清理失败：' + e.message, 'err'); }
}

async function commitNewFields() {
  const d = active;
  if (!d || !d.newFields || !d.newFields.length) return toast('没有待写入的新字段草稿', 'err');
  try {
    pushSnapshot();
    const count = d.newFields.length;
    d.bytes = await ops.addFormFields(d.bytes, d.newFields);
    d.newFields = [];
    d.dirty = true;
    await reloadDoc(d);
    toast(`已将 ${count} 个表单字段写入 PDF`, 'ok');
  } catch (e) { toast('写入字段失败：' + e.message, 'err'); }
}

function clearFormValues() {
  const d = active;
  if (!d) return;
  for (const k of Object.keys(d.fields)) d.fields[k] = '';
  markDirty();
  viewer.renderVisible();
  toast('已清空表单值');
}

async function exportFormJson() {
  const d = active;
  if (!d) return;
  const path = await P.saveFileDialog({ title: '导出表单数据 JSON', defaultName: d.name.replace(/\.pdf$/i, '') + '_form.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (!path) return;
  await P.writeFile(path, new TextEncoder().encode(JSON.stringify(d.fields || {}, null, 2)), { addRecent: false });
  toast('表单数据已导出', 'ok');
}

async function importFormJson() {
  const d = active;
  if (!d) return;
  const inp = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0]; inp.remove();
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      Object.assign(d.fields, data);
      markDirty();
      viewer.renderVisible();
      toast('已导入表单数据', 'ok');
    } catch (e) { toast('导入失败：' + e.message, 'err'); }
  });
  inp.addEventListener('cancel', () => inp.remove());
  document.body.append(inp);
  inp.click();
}

async function extractSelected() {
  const d = active;
  if (!d) return;
  const idx = S.selectedPages.size ? [...S.selectedPages] : [viewer.currentIndex()];
  try {
    const bytes = await ops.extractPages(d.bytes, idx);
    const path = await P.savePdfDialog(`${d.name.replace(/\.pdf$/i, '')} - 提取.pdf`);
    if (!path) return;
    const r = await P.writeFile(path, bytes);
    if (!r.ok) throw new Error(r.error);
    toast(`已提取 ${idx.length} 页到 ${path.split(/[\\/]/).pop()}`, 'ok');
    await openPath(path);
  } catch (e) { toast('提取失败：' + e.message, 'err'); }
}

async function insertPdf() {
  const d = active;
  if (!d) return;
  const files = await P.openPdf({ title: '选择要插入的 PDF' });
  if (!files.length) return;
  try {
    pushSnapshot();
    const at = viewer.currentIndex() + 1;
    const before = d.numPages;
    d.bytes = await ops.insertPages(d.bytes, files[0].data, null, at);
    d.dirty = true;
    const added = (await ops.pageSizes(files[0].data)).length;
    remapAnnots(d, (p) => (p > at ? p + added : p));
    await reloadDoc(d);
    toast(`已插入 ${d.numPages - before} 页`, 'ok');
  } catch (e) { toast('插入失败：' + e.message, 'err'); }
}

async function mergePdfs() {
  const d = active;
  if (!d) return;
  const files = await P.openPdf({ title: '选择要合并的 PDF（可多选）' });
  if (!files.length) return;
  try {
    pushSnapshot();
    let bytes = d.bytes;
    for (const f of files) bytes = await ops.insertPages(bytes, f.data, null, 999999);
    d.bytes = bytes;
    d.dirty = true;
    await reloadDoc(d);
    toast(`已合并 ${files.length} 份文件，共 ${d.numPages} 页`, 'ok');
  } catch (e) { toast('合并失败：' + e.message, 'err'); }
}

async function splitPdf(chunk) {
  const d = active;
  if (!d || !chunk) return;
  try {
    const parts = await ops.splitEvery(d.bytes, chunk);
    const dir = await P.chooseDir('选择拆分后的保存文件夹');
    if (!dir) return;
    const base = d.name.replace(/\.pdf$/i, '');
    for (const p of parts) {
      await P.writeFile(`${dir}/${base}_${p.from}-${p.to}.pdf`, p.bytes);
    }
    toast(`已拆成 ${parts.length} 份，保存在 ${dir}`, 'ok');
  } catch (e) { toast('拆分失败：' + e.message, 'err'); }
}

async function compressPdf(dpi, quality) {
  const d = active;
  if (!d) return;
  const before = d.bytes.length;
  toast('正在重新采样…');
  try {
    const bytes = await ops.rasterize(d.bytes, async (n, scale) => renderPageOffscreen(d.pdf, n, scale), { dpi, quality, affected: null });
    const path = await P.savePdfDialog(d.name.replace(/\.pdf$/i, '') + ' - 压缩.pdf');
    if (!path) return;
    const r = await P.writeFile(path, bytes);
    if (!r.ok) throw new Error(r.error);
    const ratio = Math.round((1 - bytes.length / before) * 100);
    toast(`已压缩：${fmtBytes(before)} → ${fmtBytes(bytes.length)}（省 ${ratio}%）`, 'ok');
    await openPath(path);
  } catch (e) { toast('压缩失败：' + e.message, 'err'); }
}

async function applyRedaction() {
  const d = active;
  if (!d) return;
  if (!d.redacts.length) return toast('先用修订工具框选内容', 'err');
  try {
    const affected = new Set(d.redacts.map((r) => r.page - 1));
    const bytes = await ops.rasterize(d.bytes, async (n, scale) => renderPageOffscreen(d.pdf, n, scale), {
      dpi: 150, quality: 0.86, affected, redacts: d.redacts,
    });
    const path = await P.savePdfDialog(d.name.replace(/\.pdf$/i, '') + ' - 已修订.pdf');
    if (!path) return;
    const r = await P.writeFile(path, bytes);
    if (!r.ok) throw new Error(r.error);
    toast(`已应用修订（${affected.size} 页栅格化），另存为 ${path.split(/[\\/]/).pop()}`, 'ok');
    await openPath(path);
  } catch (e) { toast('修订失败：' + e.message, 'err'); }
}

async function exportImages() {
  const d = active;
  if (!d) return;
  const dir = await P.chooseDir('选择导出图片的文件夹');
  if (!dir) return;
  const base = d.name.replace(/\.pdf$/i, '');
  toast(`正在导出 ${d.numPages} 页…`);
  try {
    for (let i = 1; i <= d.numPages; i++) {
      const canvas = await renderPageOffscreen(d.pdf, i, 150 / 72);
      const dataUrl = canvas.toDataURL('image/png');
      const b64 = dataUrl.split(',')[1];
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
      await P.writeFile(`${dir}/${base}_${String(i).padStart(3, '0')}.png`, arr, { addRecent: false });
    }
    toast(`已导出 ${d.numPages} 张 PNG`, 'ok');
  } catch (e) { toast('导出失败：' + e.message, 'err'); }
}

async function exportText() {
  const d = active;
  if (!d) return;
  try {
    const parts = [];
    for (let i = 1; i <= d.numPages; i++) {
      const tc = await getTextContent(d.pdf, i);
      const text = tc.items.map((it) => it.str + (it.hasEOL ? '\n' : '')).join('');
      parts.push(`===== 第 ${i} 页 =====\n${text.trim()}`);
    }
    const path = await P.saveFileDialog({ title: '导出文本', defaultName: d.name.replace(/\.pdf$/i, '') + '.txt', filters: [{ name: '文本文件', extensions: ['txt'] }] });
    if (!path) return;
    const bytes = new TextEncoder().encode(parts.join('\n\n'));
    const r = await P.writeFile(path, bytes, { addRecent: false });
    if (!r.ok) throw new Error(r.error);
    toast('文本已导出', 'ok');
  } catch (e) { toast('导出失败：' + e.message, 'err'); }
}

async function printDoc() {
  const d = active;
  if (!d) return;
  toast('正在准备打印…');
  try {
    const pages = [];
    for (let i = 1; i <= d.numPages; i++) {
      const canvas = await renderPageOffscreen(d.pdf, i, 150 / 72);
      const info = d.pages[i - 1];
      const rot = ((info.rotate || 0) % 180) === 90;
      pages.push({
        dataUrl: canvas.toDataURL('image/png'),
        wPt: rot ? info.h : info.w,
        hPt: rot ? info.w : info.h,
      });
    }
    const r = await P.printPages(pages);
    if (!r.ok && r.reason) toast('打印取消：' + r.reason, 'err');
  } catch (e) { toast('打印失败：' + e.message, 'err'); }
}

/* ────────────────────────────────────────────────────────────
   模态框
   ──────────────────────────────────────────────────────────── */
function modal({ title, iconName = 'info', body, actions = [], wide = false, onMount, collect }) {
  return new Promise((resolve) => {
    const mask = h('div', { class: 'modal-mask' });
    const box = h('div', { class: 'modal' + (wide ? ' wide' : '') });
    const close = (val) => {
      mask.remove();
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
      if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA') {
        const primary = actions.find((a) => a.primary);
        if (primary) close(collect ? collect(box) : primary.value);
      }
    };
    box.append(
      h('div', { class: 'modal-head' }, h('span', { html: icon(iconName, 18) }), h('h3', { text: title })),
      h('div', { class: 'modal-body' }, body),
    );
    if (actions.length) {
      const foot = h('div', { class: 'modal-foot' });
      for (const a of actions) {
        foot.append(h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), text: a.label, onclick: () => close(a.value != null && collect ? collect(box) : a.value) }));
      }
      box.append(foot);
    }
    mask.append(box);
    mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.append(mask);
    if (onMount) onMount(box);
    else setTimeout(() => box.querySelector('textarea, input, button')?.focus(), 30);
  });
}

function imageRatio(dataUrl) {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => res((im.naturalWidth || 1) / (im.naturalHeight || 1));
    im.onerror = () => res(2.6);
    im.src = dataUrl;
  });
}

async function pickImage() {
  const dataUrl = await new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', style: { display: 'none' } });
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      input.remove();
      if (!f) return resolve(null);
      resolve(await blobToDataURL(f));
    });
    input.addEventListener('cancel', () => { input.remove(); resolve(null); });
    document.body.append(input);
    input.click();
  });
  if (!dataUrl) return null;
  S.assetRatio = await imageRatio(dataUrl);
  return dataUrl;
}

/** 手写签名：裁掉四周空白，返回 dataURL 与宽高比，放上去不会一片白边 */
async function pickSignature() {
  const sig = await signatureModal();
  if (!sig) return null;
  S.lastSignature = sig.dataUrl;
  S.assetRatio = sig.ratio;
  return sig;
}

/** 把画布上的笔迹裁到实际范围（四周留一点边），返回 PNG 与宽高比 */
function trimInk(canvas) {
  const w = canvas.width, h = canvas.height;
  const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { dataUrl: canvas.toDataURL('image/png'), ratio: 560 / 170 };
  const pad = 6;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const out = document.createElement('canvas');
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  out.getContext('2d').drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return { dataUrl: out.toDataURL('image/png'), ratio: out.width / out.height };
}

function signatureModal() {
  return new Promise((resolve) => {
    const canvas = h('canvas', { width: 560, height: 170 });
    const pad = h('div', { class: 'sigpad' }, canvas, h('div', { class: 'ph2', text: '在这里手写签名' }));
    const body = h('div', {}, pad, h('p', { class: 'muted', style: { marginTop: '10px', fontSize: '11.5px' }, text: '签名会以 PNG 方式写入页面内容，不做身份认证用途。' }));
    let drawing = false, dirty = false;
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111';
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)];
    };
    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      dirty = true;
      const [x, y] = pos(e);
      ctx.beginPath();
      ctx.moveTo(x, y);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const [x, y] = pos(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    });
    canvas.addEventListener('pointerup', () => (drawing = false));
    const mask = h('div', { class: 'modal-mask' });
    const box = h('div', { class: 'modal' },
      h('div', { class: 'modal-head' }, h('span', { html: icon('signature', 18) }), h('h3', { text: '手写签名' })),
      h('div', { class: 'modal-body' }, body),
      h('div', { class: 'modal-foot' },
        h('button', { class: 'btn', text: '清除', onclick: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); dirty = false; } }),
        h('button', { class: 'btn', text: '取消', onclick: () => { mask.remove(); resolve(null); } }),
        h('button', { class: 'btn primary', text: '使用签名', onclick: () => {
          if (!dirty) return toast('先写一个签名', 'err');
          const out = trimInk(canvas);
          mask.remove();
          resolve(out);
        } }),
      ),
    );
    mask.append(box);
    document.body.append(mask);
  });
}

/* ────────────────────────────────────────────────────────────
   菜单（由 menus.mjs 提供）
   ──────────────────────────────────────────────────────────── */
const ACTIONS = {
  viewHome: () => setViewMode('home'),
  viewTools: () => setViewMode('tools'),
  open: openDialog,
  save: () => saveDoc(),
  saveAs: () => saveDoc({ as: true }),
  exportImages, exportText, print: printDoc,
  props: () => { if (active) setViewMode('doc'); S.sidePanel = 'props'; S.sideOpen = true; $('#sidebar').classList.remove('collapsed'); renderSidebar(); },
  closeTab: () => active && closeDoc(active.id),
  quit: () => P.win.close(),
  undo, redo,
  search: () => { if (active) setViewMode('doc'); S.sidePanel = 'search'; S.sideOpen = true; $('#sidebar').classList.remove('collapsed'); renderSidebar(); },
  selectAllPages: () => selectPageRange('all'),
  fitWidth: () => viewer.applyScale('fit-width', 0, { keepAnchor: true }),
  fitPage: () => viewer.applyScale('fit-page', 0, { keepAnchor: true }),
  'fit-width': () => viewer.applyScale('fit-width', 0, { keepAnchor: true }),
  'fit-page': () => viewer.applyScale('fit-page', 0, { keepAnchor: true }),
  actualSize: () => viewer.applyScale('custom', 1, { keepAnchor: true }),
  zoomIn: () => viewer.zoomBy(1.2),
  zoomOut: () => viewer.zoomBy(1 / 1.2),
  'zoom-in': () => viewer.zoomBy(1.2),
  'zoom-out': () => viewer.zoomBy(1 / 1.2),
  layoutSingle: () => setLayoutMode('single'),
  layoutCont: () => setLayoutMode('continuous'),
  layoutSpread: () => setLayoutMode('spread'),
  readMode: () => { document.body.classList.toggle('read-mode'); viewer.applyScale(viewer.scaleMode, viewer.fitValue, { keepAnchor: true }); },
  rotateView: () => viewer.rotate(90),
  rotateViewCCW: () => viewer.rotate(-90),
  present: togglePresent,
  theme: toggleTheme,
  toggleTools: toggleTools,
  'toggle-tools': toggleTools,
  rotatePage: () => rotateSelected(90, true),
  deletePage: () => deleteSelected(true),
  extractPages: extractSelected,
  insertPdf,
  insertBlank: insertBlankCurrent,
  toolCreate: () => openCanvasView('create'),
  toolCombine: () => openCanvasView('combine'),
  toolCompare: () => openCanvasView('compare'),
  toolEdit: () => openToolPanel('edit'),
  toolForms: () => openToolPanel('forms'),
  toolCompress: () => openToolPanel('compress'),
  toolRedact: () => openToolPanel('redact'),
  toolHighlight: () => setTool('highlight'),
  toolUnderline: () => setTool('underline'),
  toolStrike: () => setTool('strikeout'),
  toolNote: () => handleToolButton('note'),
  toolText: () => handleToolButton('textbox'),
  toolRect: () => setTool('rect'),
  toolCircle: () => setTool('circle'),
  toolLine: () => setTool('line'),
  toolArrow: () => setTool('arrow'),
  toolEraser: () => setTool('eraser'),
  toolStamp: () => { openToolPanel('stamp'); setTool('stamp'); },
  toolInk: () => setTool('ink'),
  toolSign: () => handleToolButton('sign'),
  allTools: () => openToolPanel(null),
  toolMerge: () => openCanvasView('combine'),
  toolFill: () => openToolPanel('fill'),
  toolMeasure: () => { openToolPanel('measure'); setTool('measure'); },
  toolWatermark: () => openToolPanel('watermark'),
  toolExport: () => openToolPanel('export'),
  toolProtect: () => openToolPanel('protect'),
  'zoom-menu': () => {
    openMenu($('#zoomLabel'), [
      ['适合宽度', 'Ctrl+2', 'fitWidth', 'fitWidth'],
      ['适合页面', 'Ctrl+1', 'fitPage', 'fitPage'],
      ['实际大小', 'Ctrl+0', 'fit', 'actualSize'],
      '-',
      ['50%', '', 'minus', 'zoom50'],
      ['75%', '', 'minus', 'zoom75'],
      ['100%', '', 'fit', 'zoom100'],
      ['125%', '', 'plus', 'zoom125'],
      ['150%', '', 'plus', 'zoom150'],
      ['200%', '', 'plus', 'zoom200'],
      ['400%', '', 'zoomIn', 'zoom400'],
    ]);
  },
  zoom50: () => viewer.applyScale('custom', 0.5, { keepAnchor: true }),
  zoom75: () => viewer.applyScale('custom', 0.75, { keepAnchor: true }),
  zoom100: () => viewer.applyScale('custom', 1, { keepAnchor: true }),
  zoom125: () => viewer.applyScale('custom', 1.25, { keepAnchor: true }),
  zoom150: () => viewer.applyScale('custom', 1.5, { keepAnchor: true }),
  zoom200: () => viewer.applyScale('custom', 2, { keepAnchor: true }),
  zoom400: () => viewer.applyScale('custom', 4, { keepAnchor: true }),
  annotbar: () => { S.barPinned = !S.barPinned; updateAnnotBar(); },
  refreshPanel: () => renderSidebar(),
  organizePanel: () => { if (!active) return toast('请先打开一份 PDF', 'err'); S.organize = true; openCanvasView('organize'); },
  hideSide: () => { S.sideOpen = false; $('#sidebar').classList.add('collapsed'); },
  shortcuts: showShortcuts,
  about: showAbout,
};

const { buildMenubar, openMenu } = createMenuController({ actions: ACTIONS, getActive });

/* ────────────────────────────────────────────────────────────
   主题 / 演示 / 面板
   ──────────────────────────────────────────────────────────── */
function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  localStorage.setItem('minipdf.theme', S.theme);
  const b = $('[data-act="theme"]');
  if (b) b.innerHTML = icon(S.theme === 'dark' ? 'sun' : 'moon', 18);
}
function toggleTheme() { S.theme = S.theme === 'dark' ? 'light' : 'dark'; applyTheme(); }

function setLayoutMode(mode) {
  viewer.setLayoutMode(mode);
  $$('#layoutModes .tb-icon').forEach((b) => b.classList.toggle('active', b.dataset.layout === mode));
}

function toggleTools() {
  S.toolsOpen = !S.toolsOpen;
  $('#toolsPanel').classList.toggle('collapsed', !S.toolsOpen);
}

async function togglePresent() {
  document.body.classList.toggle('present');
  const on = document.body.classList.contains('present');
  if (on) {
    viewer.applyScale('fit-page', 0);
    $('#toolsPanel').classList.add('collapsed');
  } else {
    $('#toolsPanel').classList.toggle('collapsed', !S.toolsOpen);
  }
  await P.win.fullscreen();
}

async function showShortcuts() {
  const rows = [
    ['打开 / 保存 / 另存为', 'Ctrl+O / Ctrl+S / Ctrl+Shift+S'],
    ['打印', 'Ctrl+P'],
    ['关闭标签 / 切换标签', 'Ctrl+W / Ctrl+Tab'],
    ['查找', 'Ctrl+F'],
    ['撤销 / 重做', 'Ctrl+Z / Ctrl+Y'],
    ['缩放', 'Ctrl+= / Ctrl+- / Ctrl+0'],
    ['适合宽度 / 适合页面', 'Ctrl+2 / Ctrl+1'],
    ['顺时针 / 逆时针旋转视图', 'Ctrl+] / Ctrl+Shift+['],
    ['阅读模式 / 全屏演示', 'Ctrl+H / F11'],
    ['首页 / 末页', 'Home / End'],
    ['抓手 / 选择', 'H / V'],
    ['删除选中注释', 'Delete'],
  ];
  await modal({
    title: '键盘快捷键',
    iconName: 'keyboard',
    body: h('div', {}, ...rows.map(([k, v]) => h('div', { class: 'prop-row' }, h('span', { class: 'k', text: k, style: { width: '180px' } }), h('span', { class: 'v', text: v })))),
    actions: [{ label: '知道了', value: 'ok', primary: true }],
    wide: true,
  });
}

async function showAbout() {
  const info = await P.info();
  await modal({
    title: '关于 MiniPDF',
    iconName: 'info',
    body: h('div', {},
      h('p', { html: `<b>MiniPDF ${APP_VERSION}</b> — 用同一套界面复刻 Acrobat 的阅读、注释、页面编排与填写签名工作流。` }),
      h('p', { class: 'muted', text: `Electron ${info.electron} · Chromium ${info.chrome} · pdf.js 4.10 · pdf-lib 1.17` }),
      h('p', { class: 'muted', text: 'PDF 渲染由 pdf.js 完成，写回由 pdf-lib 完成；所有处理都在本机。' }),
      h('p', { class: 'muted', text: `Agent 桥：http://127.0.0.1:${info.bridgePort || 7857}/current_view` }),
    ),
    actions: [{ label: '关闭', value: 'ok', primary: true }],
  });
}

/* ────────────────────────────────────────────────────────────
   全局事件
   ──────────────────────────────────────────────────────────── */
function hydrateIcons(root = document) {
  $$('[data-icon]', root).forEach((el) => {
    const name = el.dataset.icon;
    el.innerHTML = icon(name, 18);
    el.removeAttribute('data-icon');
  });
}

function bindUI() {
  document.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act && ACTIONS[act.dataset.act]) ACTIONS[act.dataset.act]();
  });
  $$('[data-win]').forEach((b) => b.addEventListener('click', async () => {
    const a = b.dataset.win;
    if (a === 'minimize') P.win.minimize();
    else if (a === 'maximize') {
      await P.win.maximize();
      const max = await P.win.isMaximized();
      b.innerHTML = max
        ? '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2" y="3.5" width="6.5" height="6.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 3.5V2h6v6H8.5" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>'
        : '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2.2" y="2.2" width="7.6" height="7.6" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
      b.title = max ? '还原' : '最大化';
    } else if (a === 'close') P.win.close();
  }));
  $('#titlebar').addEventListener('dblclick', (e) => {
    if (e.target.closest('button, .doc-tab')) return;
    P.win.maximize();
  });
  $('#tabHome').addEventListener('click', () => setViewMode('home'));
  $('#tabTools').addEventListener('click', () => setViewMode('tools'));
  $('#tabNew').addEventListener('click', openDialog);
  $$('#layoutModes .tb-icon').forEach((b) => b.addEventListener('click', () => setLayoutMode(b.dataset.layout)));

  $$('#rail .rail-btn').forEach((b) => b.addEventListener('click', () => {
    const panel = b.dataset.panel;
    if (panel === S.sidePanel && S.sideOpen) {
      S.sideOpen = false;
      $('#sidebar').classList.add('collapsed');
      return;
    }
    S.sidePanel = panel;
    S.sideOpen = true;
    $('#sidebar').classList.remove('collapsed');
    if (panel === 'thumbs' && S.organize === false) S.organize = false;
    renderSidebar();
  }));
  $('#sideClose').addEventListener('click', () => {
    S.sideOpen = false;
    $('#sidebar').classList.add('collapsed');
  });
  $('#sideMore').addEventListener('click', (e) => {
    openMenu(e.currentTarget, [
      ['刷新面板', '', 'redo', 'refreshPanel'],
      ['组织页面', '', 'pages', 'organizePanel'],
      ['收起侧栏', '', 'close', 'hideSide'],
    ]);
  });

  $$('#toolModes .tb-icon').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

  $('#pageInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      viewer.goToPage(Number($('#pageInput').value) || 1);
      e.target.blur();
    }
  });
  $('#pgPrev').addEventListener('click', () => viewer.goToPage((active?.ui.pageIndex || 0)));
  $('#pgNext').addEventListener('click', () => viewer.goToPage((active?.ui.pageIndex || 0) + 2));

  const qs = $('#quickSearch');
  qs.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      S.sidePanel = 'search';
      S.sideOpen = true;
      $('#sidebar').classList.remove('collapsed');
      renderSidebar();
      runSearch(qs.value, false);
    }
  });
  qs.addEventListener('input', debounce(() => {
    if (!active) return;
    if (qs.value.trim().length >= 2) {
      S.sidePanel = 'search';
      S.sideOpen = true;
      $('#sidebar').classList.remove('collapsed');
      renderSidebar();
      const inp = $('#sideBody .search-box input');
      if (inp) inp.value = qs.value;
      runSearch(qs.value, false);
    }
  }, 520));

  $('#clearRecent').addEventListener('click', async () => { await P.recentClear(); renderRecent(); });
  $('#appVer').textContent = `MiniPDF ${APP_VERSION} · pdf.js + pdf-lib`;

  // 拖放文件
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    dragDepth++;
    $('#dropMask').classList.remove('hidden');
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('#dropMask').classList.add('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('#dropMask').classList.add('hidden');
    const files = Array.from(e.dataTransfer.files || []).filter((f) => /\.pdf$/i.test(f.name));
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer());
      await openFromBytes(buf, { name: f.name });
    }
  });

  // 快捷键
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('present')) {
      document.body.classList.remove('present');
      P.win.fullscreen();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const typing = e.target.matches('input, textarea, [contenteditable]');
    if (mod && k === 'o') { e.preventDefault(); openDialog(); }
    else if (mod && k === 's') { e.preventDefault(); e.shiftKey ? saveDoc({ as: true }) : saveDoc(); }
    else if (mod && k === 'w') { e.preventDefault(); active && closeDoc(active.id); }
    else if (mod && k === 'p') { e.preventDefault(); printDoc(); }
    else if (mod && k === 'd') { e.preventDefault(); if (active) ACTIONS.props(); }
    else if (mod && k === 'f') { e.preventDefault(); $('#quickSearch').focus(); $('#quickSearch').select(); }
    else if (mod && k === 'z' && !typing) { e.preventDefault(); undo(); }
    else if (mod && k === 'y' && !typing) { e.preventDefault(); redo(); }
    else if (mod && (k === '=' || k === '+')) { e.preventDefault(); viewer.zoomBy(1.2); }
    else if (mod && k === '-') { e.preventDefault(); viewer.zoomBy(1 / 1.2); }
    else if (mod && k === '0') { e.preventDefault(); viewer.applyScale('custom', 1, { keepAnchor: true }); }
    else if (mod && k === '1') { e.preventDefault(); viewer.applyScale('fit-page', 0, { keepAnchor: true }); }
    else if (mod && k === '2') { e.preventDefault(); viewer.applyScale('fit-width', 0, { keepAnchor: true }); }
    else if (mod && k === ']' && !e.shiftKey) { e.preventDefault(); viewer.rotate(90); }
    else if (mod && (k === '[' || k === '{') && e.shiftKey) { e.preventDefault(); viewer.rotate(-90); }
    else if (mod && k === 'h' && !typing) { e.preventDefault(); ACTIONS.readMode(); }
    else if (k === 'f11') { e.preventDefault(); togglePresent(); }
    else if (mod && k === 'tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
    else if (!mod && !typing) {
      if (k === 'h') setTool('hand');
      else if (k === 'v') setTool('select');
      else if (k === 'home' && active) { e.preventDefault(); viewer.goToPage(1); }
      else if (k === 'end' && active) { e.preventDefault(); viewer.goToPage(active.numPages); }
      else if (k === 'f3') { e.preventDefault(); gotoHit((active?.currentHit || 0) + 1); }
      else if (k === 'delete' && viewer.selectedId) { e.preventDefault(); deleteAnnot(viewer.selectedId); }
    }
  });

  // 窗口尺寸变化时刷新缩放百分比
  window.addEventListener('resize', () => {
    if (active) $('#stZoom').textContent = Math.round(viewer.scale * 100) + '%';
  });
}

function cycleTab(delta) {
  if (S.docs.length < 2) return;
  const i = S.docs.findIndex((d) => d.id === S.activeId);
  const next = (i + delta + S.docs.length) % S.docs.length;
  activateDoc(S.docs[next].id);
}

function updateStatus() {
  const d = active;
  if (!d) return;
  $('#stFile').textContent = (d.path || d.name) + (d.dirty ? ' *' : '');
  $('#stDirty').classList.toggle('hidden', !d.dirty);
  $('#pageTotal').textContent = String(d.numPages);
  $('#stSize').textContent = `${Math.round(d.pages[viewer.currentIndex()]?.w || 0)}×${Math.round(d.pages[viewer.currentIndex()]?.h || 0)} pt`;
  $('#stZoom').textContent = Math.round(viewer.scale * 100) + '%';
}

/* ────────────────────────────────────────────────────────────
   启动
   ──────────────────────────────────────────────────────────── */
async function boot() {
  applyTheme();
  hydrateIcons();
  buildMenubar();
  bindUI();
  renderHomeTools();
  renderAnnotBar();
  renderToolsGrid();
  await renderRecent();
  const info = await P.info();
  const d = document.querySelector('.welcome-foot code');
  if (d) d.textContent = `127.0.0.1:${info.bridgePort || 7857}`;
  P.onCloseRequest(async () => {
    const dirty = S.docs.filter((d) => d.dirty);
    if (!dirty.length) return P.closeResponse(true);
    const ok = await modal({
      title: '还有未保存的改动',
      iconName: 'save',
      body: h('p', { text: `${dirty.map((d) => d.name).join('、')} 有未保存的改动。直接退出会丢失这些修改。` }),
      actions: [{ label: '取消', value: null }, { label: '仍然退出', value: 'quit', primary: true }],
    });
    P.closeResponse(ok === 'quit');
  });
  registerBridge({ P, S, getActive, viewer, setTool, renderSidebar, applyTheme, createAnnot, toast });
  registerSmoke({
    P, S, getActive, viewer, ops, loadPdf, getTextContent, renderPageOffscreen,
    openFromBytes, openPath, runSearch, createAnnot, promptNote, undo, redo,
    pushSnapshot, renderSidebar, openToolPanel, setTool, signatureModal, imageRatio,
    doMovePage, rotateSelected, applyTheme,
    modal, setViewMode, openCanvasView, setLayoutMode, comparePdfBytes,
  });
  const openArg = new URLSearchParams(location.search).get('open');
  if (openArg) await openPath(openArg);
  if (S.docs.length === 0) showWelcome();
  updateUndoButtons();
  // 演示样式
  const style = document.createElement('style');
  style.textContent = `body.present #titlebar,body.present #toolbar,body.present #rail,body.present #sidebar,body.present #toolsPanel,body.present #statusbar{display:none!important}
  body.present #main{height:100vh}body.present #pages{padding:0}body.present .page{box-shadow:none}`;
  document.head.append(style);
}

boot();
