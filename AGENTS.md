# AGENTS.md — MiniPDF

给接手本仓库的 AI 代理（Antigravity）的工作约定。动代码前先读完这一页。

## 这是什么

面向真实工作流的 PDF 桌面应用（Electron + pdf.js 渲染 + pdf-lib 写回），把 Acrobat 那套做出来：
**读、搜、注释、填表、签名、编排页面、真修订**。所有处理在本机完成，文件不上传。当前版本 1.2.1。

## 路径与运行

- 仓库：`D:\REA\minipdf`
- 开发：`npm start`
- 起本地静态服务（不启 Electron 时）：`npm run serve`
- 生成样例 PDF：`npm run sample`
- 打安装包：`npm run dist` / 免安装目录：`npm run dist:dir`

## 硬约束

- 语言：中文注释与文档，标识符英文。
- 改完必须实际打开 PDF 验证一遍（`samples/` 里有样例）：注释/文字/图片**要真的写进文件**，
  重开文件后仍在。历史上有过「文字从未真正写入文件」的根因 bug（见 commit `4cbd49a`），别再犯。
- `dist/`、`node_modules/`、`build/` 产物不进仓库。
- 不做云上传、不引第三方在线服务。

## 工作区状态（2026-12-03 交接时）

**有未提交改动，属于正在进行中的功能**：

- 修改：`README.md` `app/css/app.css` `app/js/{app,engine,icons,ops,viewer}.mjs`
  `electron/main.cjs` `package.json` `package-lock.json` `docs/REA-应用记录.md`
- 新增（未跟踪）：`app/js/bridge.mjs` `app/js/menus.mjs` `app/js/panels.mjs` `app/js/smoke.mjs`

接手时先 `git status`，**不要丢弃这些改动**；确认无误后再决定继续做还是先提一个 WIP。

## 最近的提交（上下文）

```
4cbd49a 1.0.2：文字格式全套 + 图片翻转裁剪替换，修掉文字从未真正写入文件的根因
57f7f63 修好编辑：文本框点页面没反应（工具 id 与绘制集合不一致）
7752488 MiniPDF 1.0.0：Acrobat 工作流复刻（读/搜/注释/填表/编排/真修订）
```

## 结构与约定

- `app/js/engine.mjs` 渲染与文档模型，`ops.mjs` 编辑操作，`viewer.mjs` 视图层；
  新增的 `bridge.mjs` / `menus.mjs` / `panels.mjs` 是交接时的半成品，先读再改。
- 界面文字用中文；`app/js/icons.mjs` 是图标表，新增图标走这里，不要在 HTML 里内联 SVG。
