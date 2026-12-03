import { $, h } from './util.mjs';
import { icon } from './icons.mjs';

export const MENUS = [
  ['文件', [
    ['打开…', 'Ctrl+O', 'open', 'open'],
    ['保存', 'Ctrl+S', 'save', 'save'],
    ['另存为…', 'Ctrl+Shift+S', 'save', 'saveAs'],
    '-',
    ['导出图片…', '', 'image', 'exportImages'],
    ['导出文本…', '', 'text', 'exportText'],
    ['打印…', 'Ctrl+P', 'print', 'print'],
    '-',
    ['文档属性', 'Ctrl+D', 'info', 'props'],
    ['关闭标签', 'Ctrl+W', 'close', 'closeTab'],
    '-',
    ['退出', 'Alt+F4', 'external', 'quit'],
  ]],
  ['编辑', [
    ['撤销', 'Ctrl+Z', 'undo', 'undo'],
    ['重做', 'Ctrl+Y', 'redo', 'redo'],
    '-',
    ['查找', 'Ctrl+F', 'search', 'search'],
    ['全选页面', '', 'selectAll', 'selectAllPages'],
  ]],
  ['视图', [
    ['适合宽度', 'Ctrl+2', 'fitWidth', 'fitWidth'],
    ['适合页面', 'Ctrl+1', 'fitPage', 'fitPage'],
    ['实际大小', 'Ctrl+0', 'fit', 'actualSize'],
    '-',
    ['放大', 'Ctrl+=', 'zoomIn', 'zoomIn'],
    ['缩小', 'Ctrl+-', 'zoomOut', 'zoomOut'],
    '-',
    ['向右旋转视图', 'Ctrl+]', 'rotateCw', 'rotateView'],
    ['演示模式', 'F11', 'presentation', 'present'],
    ['切换主题', '', 'moon', 'theme'],
    ['工具面板', '', 'panelRight', 'toggleTools'],
  ]],
  ['文档', [
    ['旋转所选页 +90°', '', 'rotateCw', 'rotatePage'],
    ['删除所选页', '', 'trash', 'deletePage'],
    ['提取所选页…', '', 'extract', 'extractPages'],
    ['插入 PDF…', '', 'merge', 'insertPdf'],
    '-',
    ['压缩 / 优化…', '', 'compress', 'toolCompress'],
    ['水印 / 页眉页脚…', '', 'watermark', 'toolWatermark'],
    ['应用修订…', '', 'redact', 'toolRedact'],
  ]],
  ['注释', [
    ['高亮', '', 'highlight', 'toolHighlight'],
    ['下划线', '', 'underline', 'toolUnderline'],
    ['删除线', '', 'strike', 'toolStrike'],
    ['便签', '', 'note', 'toolNote'],
    ['文本框', '', 'text', 'toolText'],
    ['椭圆', '', 'circle', 'toolCircle'],
    ['图章…', '', 'stamp', 'toolStamp'],
    ['手绘', '', 'pen', 'toolInk'],
    ['签名…', '', 'signature', 'toolSign'],
  ]],
  ['工具', [
    ['所有工具', '', 'tools', 'allTools'],
    ['合并文件…', '', 'merge', 'toolMerge'],
    ['填写和签名', '', 'form', 'toolFill'],
    ['测量距离', '', 'ruler', 'toolMeasure'],
    ['导出', '', 'download', 'toolExport'],
    ['优化 PDF', '', 'compress', 'toolCompress'],
    ['保护（未实现）', '', 'lock', 'toolProtect'],
  ]],
  ['帮助', [
    ['键盘快捷键', '', 'keyboard', 'shortcuts'],
    ['关于 MiniPDF', '', 'info', 'about'],
  ]],
];

const DOC_REQUIRED = new Set([
  'save', 'saveAs', 'print', 'exportImages', 'exportText', 'props', 'closeTab',
  'undo', 'redo', 'fitWidth', 'fitPage', 'actualSize', 'zoomIn', 'zoomOut',
  'rotateView', 'rotatePage', 'deletePage', 'extractPages', 'insertPdf',
]);

/** 初始化菜单栏与弹出菜单控制 */
export function createMenuController({ actions, getActive }) {
  let openMenuEl = null;

  function closeMenu() {
    if (!openMenuEl) return;
    openMenuEl.menu.remove();
    openMenuEl.anchor.classList.remove('open');
    openMenuEl = null;
    document.removeEventListener('mousedown', outside, true);
  }

  function outside(e) {
    if (!openMenuEl) return;
    if (openMenuEl.menu.contains(e.target) || openMenuEl.anchor.contains(e.target)) return;
    closeMenu();
  }

  function openMenu(anchor, items) {
    closeMenu();
    const r = anchor.getBoundingClientRect();
    const menu = h('div', { class: 'menu' });
    const hasDoc = !!getActive();
    for (const it of items) {
      if (it === '-') {
        menu.append(h('div', { class: 'menu-sep' }));
        continue;
      }
      const [label, sc, ic, act] = it;
      const disabled = DOC_REQUIRED.has(act) && !hasDoc;
      menu.append(h('button', {
        class: 'menu-item' + (disabled ? ' disabled' : ''),
        onclick: () => { closeMenu(); actions[act] && actions[act](); },
      },
      h('span', { html: icon(ic, 16) }),
      h('span', { text: label }),
      sc ? h('span', { class: 'sc', text: sc }) : null));
    }
    menu.style.visibility = 'hidden';
    $('#overlayRoot').append(menu);
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.min(r.left, window.innerWidth - mw - 8) + 'px';
    menu.style.top = Math.min(r.bottom + 2, window.innerHeight - mh - 8) + 'px';
    menu.style.visibility = '';
    anchor.classList.add('open');
    openMenuEl = { menu, anchor };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  }

  function buildMenubar() {
    const bar = $('#menubar');
    bar.replaceChildren();
    for (const [name, items] of MENUS) {
      const btn = h('button', { class: 'menu-btn', text: name });
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        openMenu(btn, items);
      });
      btn.addEventListener('mouseenter', () => {
        if (openMenuEl && openMenuEl.anchor !== btn) openMenu(btn, items);
      });
      bar.append(btn);
    }
  }

  return { buildMenubar, openMenu, closeMenu };
}
