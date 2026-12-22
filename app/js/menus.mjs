import { $, h } from './util.mjs';
import { icon } from './icons.mjs';

export const MENUS = [
  ['文件', [
    ['主页', '', 'home', 'viewHome'],
    ['工具中心', '', 'grid', 'viewTools'],
    '-',
    ['打开…', 'Ctrl+O', 'open', 'open'],
    ['创建 PDF…', '', 'filePlus', 'toolCreate'],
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
    '-',
    ['编辑 PDF', '', 'text', 'toolEdit'],
  ]],
  ['视图', [
    ['适合宽度', 'Ctrl+2', 'fitWidth', 'fitWidth'],
    ['适合页面', 'Ctrl+1', 'fitPage', 'fitPage'],
    ['实际大小', 'Ctrl+0', 'fit', 'actualSize'],
    '-',
    ['单页视图', '', 'layoutSingle', 'layoutSingle'],
    ['连续滚动', '', 'layoutCont', 'layoutCont'],
    ['双页对开', '', 'layoutSpread', 'layoutSpread'],
    '-',
    ['放大', 'Ctrl+=', 'zoomIn', 'zoomIn'],
    ['缩小', 'Ctrl+-', 'zoomOut', 'zoomOut'],
    '-',
    ['向右旋转视图', 'Ctrl+]', 'rotateCw', 'rotateView'],
    ['向左旋转视图', 'Ctrl+Shift+[', 'rotateCcw', 'rotateViewCCW'],
    ['阅读模式', 'Ctrl+H', 'bookOpen', 'readMode'],
    ['演示模式', 'F11', 'presentation', 'present'],
    ['切换主题', '', 'moon', 'theme'],
    ['工具面板', '', 'panelRight', 'toggleTools'],
  ]],
  ['文档', [
    ['组织页面…', '', 'pages', 'organizePanel'],
    ['旋转所选页 +90°', '', 'rotateCw', 'rotatePage'],
    ['删除所选页', '', 'trash', 'deletePage'],
    ['提取所选页…', '', 'extract', 'extractPages'],
    ['插入 PDF…', '', 'merge', 'insertPdf'],
    ['插入空白页', '', 'filePlus', 'insertBlank'],
    '-',
    ['水印 / 页眉页脚 / 背景 / 贝茨…', '', 'watermark', 'toolWatermark'],
    ['比较文件…', '', 'compare', 'toolCompare'],
    ['压缩 / 优化…', '', 'compress', 'toolCompress'],
    ['修订与清理文档…', '', 'redact', 'toolRedact'],
  ]],
  ['注释', [
    ['高亮', '', 'highlight', 'toolHighlight'],
    ['下划线', '', 'underline', 'toolUnderline'],
    ['删除线', '', 'strike', 'toolStrike'],
    ['便签', '', 'note', 'toolNote'],
    ['文本框', '', 'text', 'toolText'],
    ['矩形', '', 'square', 'toolRect'],
    ['椭圆', '', 'circle', 'toolCircle'],
    ['直线', '', 'minus', 'toolLine'],
    ['箭头', '', 'arrow', 'toolArrow'],
    ['图章…', '', 'stamp', 'toolStamp'],
    ['手绘', '', 'pen', 'toolInk'],
    ['橡皮擦', '', 'eraser', 'toolEraser'],
    ['签名…', '', 'signature', 'toolSign'],
  ]],
  ['工具', [
    ['工具中心', '', 'grid', 'viewTools'],
    ['所有工具面板', '', 'tools', 'allTools'],
    '-',
    ['创建 PDF…', '', 'filePlus', 'toolCreate'],
    ['合并文件…', '', 'merge', 'toolCombine'],
    ['准备表单', '', 'form', 'toolForms'],
    ['填写和签名', '', 'signature', 'toolFill'],
    ['比较文件…', '', 'compare', 'toolCompare'],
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
  'rotateView', 'rotateViewCCW', 'rotatePage', 'deletePage', 'extractPages', 'insertPdf', 'insertBlank',
  'layoutSingle', 'layoutCont', 'layoutSpread', 'readMode',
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
