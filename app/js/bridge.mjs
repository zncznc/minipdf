import { $, clamp } from './util.mjs';

/** Agent 桥（REA GUI 协议骨架）：宿主持有全部状态，桥只做转发 */
export function registerBridge({ P, S, getActive, viewer, setTool, renderSidebar, applyTheme, createAnnot, toast }) {
  function bridgeCurrentView() {
    const d = getActive();
    return {
      app: 'MiniPDF',
      document: d ? { name: d.name, path: d.path, pages: d.numPages, dirty: d.dirty, saved: !!d.path } : null,
      page: d ? viewer.currentIndex() + 1 : null,
      zoom: Math.round(viewer.scale * 100) / 100,
      tool: S.tool,
      panel: S.sidePanel,
      selection: viewer.selectedId && d ? d.annots.find((a) => a.id === viewer.selectedId) || null : null,
      annotations: d ? d.annots.length : 0,
      redactions: d ? d.redacts.length : 0,
      toolPanel: S.panelTool,
    };
  }

  P.onBridgeCall(async ({ id, tool, args }) => {
    try {
      let result;
      if (tool === 'current_view') {
        result = bridgeCurrentView();
      } else if (tool === 'open_target') {
        const d = getActive();
        if (!d) throw new Error('没有打开的文档');
        const page = clamp(Number(args.page) || 1, 1, d.numPages);
        if (args.rect) await viewer.scrollToRect(page, args.rect);
        else viewer.goToPage(page);
        if (args.annotId) {
          viewer.selectedId = args.annotId;
          viewer.renderAnnotations();
        }
        result = `已切到第 ${page} 页`;
      } else if (tool === 'set_view') {
        if (args.panel) { S.sidePanel = args.panel; S.sideOpen = true; $('#sidebar').classList.remove('collapsed'); renderSidebar(); }
        if (args.zoom === 'fit-width') viewer.applyScale('fit-width', 0, { keepAnchor: true });
        else if (args.zoom === 'fit-page') viewer.applyScale('fit-page', 0, { keepAnchor: true });
        else if (Number(args.zoom)) viewer.applyScale('custom', Number(args.zoom), { keepAnchor: true });
        if (args.tool) setTool(args.tool);
        if (args.theme) { S.theme = args.theme; applyTheme(); }
        result = `视图已更新：${JSON.stringify(bridgeCurrentView())}`;
      } else if (tool === 'annotate') {
        const d = getActive();
        if (!d) throw new Error('没有打开的文档');
        const page = clamp(Number(args.page) || viewer.currentIndex() + 1, 1, d.numPages);
        const rect = args.rect || [72, 72, 260, 100];
        const a = createAnnot({
          page, type: args.type || 'note', rects: [rect],
          color: args.color || S.color, content: args.content || '',
          points: args.points || null, strokeWidth: args.strokeWidth || 2,
        });
        result = { ok: true, id: a.id, page, note: '已在页面写入注释，Ctrl+S 才会落盘' };
      } else if (tool === 'propose_patch') {
        S.suggestions.push({ text: args.text || '', ts: Date.now() });
        toast('Agent 建议了一条改动（未应用）');
        result = { ok: true, applied: false, note: '建议已记录，等待用户在界面确认' };
      } else {
        throw new Error(`不支持的工具 ${tool}`);
      }
      P.bridgeResult({ id, ok: true, result });
    } catch (err) {
      P.bridgeResult({ id, ok: false, error: err.message });
    }
  });
  P.bridgeReady();
}
