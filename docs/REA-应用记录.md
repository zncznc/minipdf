# 这次复刻里实际用到的 REA / Eleven 写法

对象：`D:\REA` 下的 REA 提示词契约（`REA提示词-完整版.md`）、`eleven-skills/*`、
`agent驱动GUI协议-规格.md`。下面只记"真的落到了代码或验收里"的部分，不列口号。

---

## 1. first-look：先确认对象是什么，再动手

对 `Acrobat DC 2023\Setup.exe` 做了一次 first-look：

| 观察（Observation） | 证据 |
|---|---|
| 安装器是 MSI 引导器，不是单文件 exe | `Setup.exe` 420 KB；同目录 `AcroPro.msi` 13 MB + 7 个 CAB + 一个 340 MB MSP |
| 主安装包是 `AcroPro.msi`，带 25 种语言的 MST | `setup.ini` 的 `[Product] msi=AcroPro.msi`、`Languages=2052;...` |
| 界面文案不在可直接读的流里 | `!Feature` / `!UIText` 提取出来是 MSI 压缩表，`strings` 无有效文本 |

**Unknown（没有当成结论）**：Acrobat 的具体菜单文案、图标与布局参数没有从安装包中取到。
因此界面是按"公开可见的行为面 + 通用交互惯例"重建的，不声称逐像素一致。
这也决定了后续验收口径：**验行为，不验像素**。

---

## 2. Evidence discipline：把"看到"与"推断"分开

README 的验收表只写工具能复现的数字（命中 16 处、文本长度 767→0、注释 7 种读回 7 种），
没有写"和 Acrobat 一模一样"这种无法证伪的话。能力缺口单列一张表，写清为什么不做
（AES 加密、OCR、正文重排），而不是留一个点了没反应的按钮。

对应 REA 的四条纪律里最有用的一条：

> 证据不全导致的"没看到"不等于"不存在"。

所以 `!UIText` 读不出字符串，结论是"这条证据路径不可用"，不是"Acrobat 没有这些文案"。

---

## 3. verify_reconstruction：每条主张都要有 pass / fail / unknown

`MINIPDF_SMOKE` + `MINIPDF_SCENE` 把"声称"变成可重跑的断言：

| 主张 | 判据 | 结果 |
|---|---|---|
| 能写标准注释 | 写完后用 pdf.js `getAnnotations()` 读 subtype | 7/7 命中 |
| 中文便签不乱码 | 读回 `contentsObj.str` 与原文比对 | 一致 |
| 表单能写回 | pdf.js 与 pdf-lib 两侧读 `/V` | 都是 `Ada Lovelace` |
| 修订是真删 | 栅格化后该页文本长度 | 767 → 0 |
| 排序真改页序 | 移动后第 1 页文本 | 变成原第 3 页 |

失败场景也保留：`unsupported tool` 返回可执行提示；加密文件保存失败会明确说
"不支持写回加密文件"，而不是静默生成一个坏文件。

---

## 4. Eleven 的交付口径：报告模板 + 停止条件

- 每个场景的 smoke 输出是固定字段（`pages / rendered / annots / savedAnnots / ok`），
  不是一段"我完成了"的作文；
- 明确停止条件：不做 OCR、不做加密、不做正文重排——理由写进 README，避免"越做越像半成品"；
- 遇到 `constructor.name` 在压缩产物里失效这种坑，写进"踩过的坑"，让下次不用再撞。

---

## 5. agent 驱动 GUI 协议：只抄骨架

按 `agent驱动GUI协议-规格.md` 落了一个最小实现（`electron/main.cjs` + `app/js/app.mjs`）：

| 规格里的要求 | 实现 |
|---|---|
| 宿主持有全部状态 | 桥只做转发，状态在渲染进程的 `S` / `viewer` 里 |
| 一行一 JSON、一请求一响应 | HTTP + JSON，`{ok,text,result}` |
| 读上下文 | `current_view`（文档、页、缩放、工具、面板、选中注释） |
| 改视线 | `open_target`（页 / 矩形 / 注释）、`set_view`（面板 / 缩放 / 工具 / 主题） |
| 写项目 | `annotate`（写注释，但不落盘，仍需人按 `Ctrl+S`） |
| 建议性写 | `propose_patch`（只记录 + 提示，永不自动应用） |
| 错误要可执行 | 未知工具返回「不支持的工具 X」 |

没有做 REST/WebSocket 之外的协议，也没有把工具调用直接映射成"立刻写盘"。

---

## 6. 没照搬的

- Eleven 的 `shader-check` / `gpu_profile`：Metal 专用，本机没有对应通道；
- `open_function` 这类"驱动另一个窗口"的工具：MiniPDF 的被观察对象是 PDF 页面，
  用 `open_target` 代替，没必要再造一层"函数视图"；
- REA 的 `compare_application_versions`：手上只有一个 Acrobat 版本，没有可比对象，
  强行比较会变成编造。

---

## 7. 结论

REA 那套东西真正有用的不是"提示词模板"，而是三条约束：
**先看证据再下结论、每条主张都要能复跑、做不到就明说**。
MiniPDF 的验收表和"没做的"清单，就是这三条在工程上的落点。

## 1.0.1：修「编辑基本不能用」

**症状**：选「编辑 → 添加文本」，按钮亮着，点页面没反应。

**定位**（读代码 5 分钟，不靠猜）：`viewer.mjs` 里 `DRAW_TOOLS` 只写了 `freetext`，
而 UI（工具条 / 注释面板 / 编辑面板）用的工具 id 是 `textbox`。
`onPointerDown` 第一道闸就是 `if (!DRAW_TOOLS.has(this.tool)) return;`，
于是点击被静默吞掉 —— 没有报错、没有日志，只有"按钮没反应"。

**连带修掉的四处**（都是同一个功能链路上一试就露的）：

1. `contenteditable` 回车生成 `<div>`，`textContent` 把换行吃掉 → 存进去两行变一行。
2. 选中框后按退格，外层 keydown 把整个框删了 → 加 `isContentEditable` 判断。
3. 点一下框就 `renderAnnotations()` 重建 DOM，刚拿到的焦点被扔掉 → 选中态只切 class。
4. 图片/签名固定 132×20pt，宽高比被拉扁 → 按 `naturalWidth/Height` 放置。

**加的东西**：框高随文字自动增长、白底覆盖原文（默认开，可关）、宽度可调、
方向键 1pt 微调、签名自动裁白边、工具面板加字号。

**证据**（`MINIPDF_SCENE=edit`，打包版同样跑通）：

| 主张 | 读数 |
|---|---|
| 点页面出框 | `boxCreated: 1` |
| 输入留住 | 3 行、框高 51.5pt（= 3×15.84+4） |
| 框里退格不删框 | `backspaceKeptBox: true` |
| 图片不变形 | 400×100 的图 → `imageRatio: 4` |
| 签名不变形 | 240×80 → `signRatio: 3` |
| 白底生效 | 同区域黑色像素 7713（白底）vs 8293（透明） |
| 存进去能看见 | 文本区 3349 个暗像素、3 个 Image XObject |

---

## 1.0.2：从安装包里把「格式」命令面挖出来，再逐条落地

### 取证：这次读到了界面定义，不是猜

1.0.0 时 `AcroPro.msi` 的 `!Feature` / `!UIText` 表是压缩流，`strings` 读不出文案，
只能按"公开可见行为"重建界面。1.0.2 换了一条路径：

| 步骤 | 命令 / 位置 | 拿到什么 |
|---|---|---|
| 1 | 7-Zip 打开 `Setup.exe` → `AcroPro.msi` 的 `Languages.cab` | 25 个语言的界面资源包 |
| 2 | 解出 `.aapp1` 等文件 | XML 结构的界面定义（61 个模块、275 个命令） |
| 3 | 在 `edit.aapp1` 里找 `<RHP>` 节点 | 「编辑 PDF」工具条的格式命令全集 |

提取到的格式命令（这是 Acrobat 自己的命令名，不是我编的菜单）：

```
TouchUpFontName  TouchUpFontSize  TouchUpFillColor
TouchUpBold  TouchUpItalic  TouchUpUnderline  TouchUpSuperscript  TouchUpSubscript
TouchUpBulletedList  TouchUpNumberedList
TouchUpLeftAlign  TouchUpCenterAlign  TouchUpRightAlign  TouchUpJustifyAlign
TouchUpLineSpacing  TouchUpParagraphSpacing
TouchUpHorizontalScaling  TouchUpCharacterSpacing
```

同层还有 `TouchUpFlipHorizontal / FlipVertical / RotateClockwise / Crop / ReplaceImage /
BringToFront / SendToBack`，以及 `ScanDocOCR`。

**这就是 1.0.2 的功能面清单**：不按"我觉得该有什么"排，按安装包里的命令排。
读不出的（OCR 引擎、字体嵌入策略）仍然标 ❌，不假装。

### 根因：不是界面问题，是画布返回了空白

用户第二次反馈"编辑功能还是不能用"。这次没有直接改 UI，而是先问"字到底有没有被画出来"：

```
renderTextBox(a, w, h, scale)
  ├── src = canvas;  drawLines(ctx, ...)     ← 字画在这里
  ├── if (!rot && !flipH && !flipV) return out;   ← 返回的是另一张空白画布
```

不旋转不翻转是最常走的分支，于是：

- 预览 canvas 全透明 → "加了字看不见"；
- `textboxToPng()` 得到全透明 PNG → 存进 PDF 的是一张透明图 → "保存了也没有"。

所有中间状态（`a.content`、`a.rects`、`boxCreated: 1`）都是对的，所以上一版的自检
**看不出问题** —— 它验的是"我建了框、我改了文本"，不是"像素里有没有字"。

修法两行：快路径返回 `src`；同时给自检加一条**像素断言**：

```js
canvasInk(canvas)   // alpha>24 的像素数，编辑场景从 0 → 4332
```

REA 那句"证据不全导致的没看到不等于不存在"，反过来也成立：
**状态对不等于产物对**。验收要读产物。

### 证据（`MINIPDF_SCENE=text-props` / `text-save` / `img-props`）

| 主张 | 判据 | 读数 |
|---|---|---|
| 字体真的换了 | 面板值 vs 注释对象 | 宋体 / `SimSun` 一致 |
| 字号改了重排 | 框高 | 12pt → 19.8pt；24pt → 67.4pt |
| 颜色真的换了 | 画布墨色均值 | `#e8453c` → 读回 `(232,69,60)` |
| 粗/斜/下划线 | 对象 + 墨量 | 三项 true，墨量 4659 → 6977 |
| 对齐 | 对象 | `center`，重绘后墨量平稳（6973） |
| 行距 | 框高 | 2.0 倍 → 100pt（= 4 + 2×48） |
| 字距 | 同串宽度（固定 8 字符、520pt 宽，排除折行） | 99.8 → 131.8（+4×8） |
| 水平缩放 | 同上 | 160% → 191.6 |
| 旋转不压扁 | 换尺寸排版再旋转 | 转 90° 后墨量 10012（≈原 10016），字不变形 |
| 存进文件 | 重开后页面像素 | 7883 个红色像素、1 个 Image XObject |
| 图片转 90° 不拉扁 | 矩形宽高 | 132×33 → 33×132 |
| 裁剪 | 裁掉左右各 25% | 400×100 → 200×100，比例 2.0，左上角仍是原图蓝 `(20,115,230)` |

### 这一版改掉的两个"看不出来"的坑

1. **输入层和 canvas 用两套参数**：改字号后 canvas 重绘了，可 contenteditable 还按旧字号显示，
   边打字边改会跳。现在 `styleEditLayer()` 是唯一来源，两边同时更新。
2. **回车后框的位置算错**：`syncHeight()` 里 `el.style.top = (rect[3]-hpt) + 'px'` 把
   PDF 点当屏幕像素用，缩放不是 100% 时框会跳走。改成直接调 `placeTextbox()` 走同一套换算。

---

## 1.1.0：Bug 修复、测量工具与模块化拆分

1. **Bug 修复**：
   - `transformRaster()` 旋转 90°/270° 时改用宽高互换画布，消除保存后缩水留白（`img-props` 实测旋转后位图尺寸为 `100×400`）；
   - `rasterize()` 在旋转页上修订时改为优先使用 `viewport.convertToViewportRectangle()` 换算遮盖坐标；
   - `ink` / `arrow` 矢量注释改用局部相对坐标并补齐透明命中层与 `.del` 删除按钮；
   - 补齐 `Ctrl+D` 文档属性快捷键，保护输入框/文本框内 `Ctrl+Z` / `Ctrl+Y` 不误触发整页撤销；
   - `startAnnotMove()` 的 `setPointerCapture` 增加异常保护，避免合成指针事件抛 `NotFoundError`。
2. **新增功能**：新增「测量」工具（`measure`），支持页面拖拽测距与 `mm / cm / in / pt` 单位切换，并将标尺写回标准 PDF `Line` 注释（`MINIPDF_SCENE=measure` 实测 `50.27 mm`，`savedAnnots: 1`）。
3. **模块化拆分**：将原 3129 行的 `app/js/app.mjs` 拆分为 `menus.mjs`、`panels.mjs`、`bridge.mjs`、`smoke.mjs` 与精简后的 `app.mjs`（1948 行）。

## 1.1.1：记住上次打开/保存目录

- `electron/main.cjs` 新增 `getLastDir()` / `resolveDefaultPath()`，在 `state.json` 持久化 `lastDir`，并接入 `dialog:openPdf`、`dialog:savePdf`、`dialog:saveFile`、`dialog:chooseDir` 与 `addRecent()`，打开、保存和选目录均默认定位到上次路径。

## 1.2.0：深入解析 Acrobat `Languages.cab` 32 个模块并补齐高频能力

- **REA 取证**：从 `D:\下载\pdf软件\Acrobat DC 2023\Languages.cab` 展开 1677 个 `.aapp*` 界面定义（32 个 `.aapp1` 英文命令模块，`.aapp24` 为简体中文），重点比对 `edit.aapp1`（`Watermark` / `HeaderFooter`）、`comments.aapp1`（`Circle` / `LineThicknessCmd`）、`stamp.aapp1`（`AddStamp`）与 `pages.aapp1`（`CropPages` / `ReplacePages`）。
- **落地更新**：新增文字水印（斜角/字号/透明度/颜色/页范围）、页眉页脚（支持 `{page}/{total}`）、椭圆标准注释（`Circle`）、线宽选择（`1/2/4/6pt`）、图章工具（5 种预置 + 自定义文字与日期）、页面 `CropBox` 裁剪与页面替换。
- **验证（`MINIPDF_SCENE=acrobat-ext`）**：`circleSaved: true`、`stampXObjects: 1`、`wmHfXObjects: 3`、`cropBox: [595,842] -> [555,782]`、`ok: true`。

## 1.2.1：修复标题栏空白区域无法拖动窗口

- `app/css/app.css` 将 `#tabstrip` 由 `-webkit-app-region: no-drag` 改为 `drag`，仅对 `.doc-tab` 与 `.tab-new` 保留 `no-drag`。

## 2.0.0：深入复刻 Acrobat DC 2023 全工作流界面与功能并修复已知缺陷

### REA 取证证据

- 安装包 `D:\下载\pdf软件\Acrobat DC 2023\Setup.exe`：`sha256: 04889538532f10f910029a5ef65068aed713019fb50462546e82ee8ced81350b`，REA 证据 ID `ev_2802b1223b16bdc1dc8baf851406ac381ac7f02824a03308cc2864cde799e924`（PE 资源视图 `ev_a6c47d94629843a4162064cdac68edc3f0290398d3a3757dc5b2356c29963178`）。
- `Core.cab` 解出 31 个 `*_R_RHP.aapp`、`index.html`、`manifest.json`，提取 Spectrum 色彩 token：`#1473e6`、`#0d66d0`、`#d7373f`、`#268e6c`、`#fa0f00`。
- `Languages.cab` 解出 32 个 `.aapp24` 简体中文模块，重点对照 `appcenter`、`home`、`compare`、`pages`、`comments`、`edit`、`fillsign`、`forms`、`optimizepdf`、`redact`、`combine` 的 TopBar/RHP XML 定义。

### 界面与功能落地

- **界面架构复刻（Spectrum token + `app/js/views.mjs`）**：固定系统标签「主页 / 工具中心」、上下文居中二级工具栏 `#subbar`、全画布视图 `#appCanvas`（组织页面网格 / 比较文件 / 合并文件 / 创建 PDF）、单页/连续/双页对开模式与阅读模式（`Ctrl+H`）、`Ctrl+Shift+[` 逆时针旋转与 `Home`/`End` 跳页。
- **核心功能补齐**：
  - `ops.mjs`：新增 `line` 标准注释、`MARK_TYPES` 快捷标记（`checkmark`/`cross`/`circlemark`/`linemark`/`dotmark`）、`readAnnotNames()`（读取 `/NM`、`/T`、`/Subtype`、`/Rect`）、`insertBlankPage()`、`addBackground()`（前置 `/Contents` 数组不遮挡正文）、`addBatesNumbering()`、`addFormFields()`（文本框/复选框/下拉框）、`sanitizePdf()`、`createBlankPdf()`、`createPdfFromImages()`、`createPdfFromText()`；`savePdf()` 统一烘焙 `BAKED_TYPES`。
  - `panels.mjs`：扩充水印面板（文档背景、贝茨编号）并新增「准备表单」面板（新增字段、清空、导出/导入 JSON）。
  - `app.mjs`：评论面板支持筛选/排序/搜索/编辑/导出；缩略图改用 `IntersectionObserver` 懒渲染并支持 `Shift+Click` 连选；新增橡皮擦（擦除 `.annot.ink`）、粘性工具（保持选中）与 19 个图标（`icons.mjs`）。

### 修复的缺陷

- 修复 `index.html` 8 处 kebab-case `data-act` 与 `ACTIONS` 命名不一致导致工具栏按钮失效。
- 修复 `modal()` 点取消时仍执行 `collect()` 的 bug。
- 修复 `renderAnnotBar()` 图标键名错误导致回退到占位图标，并补入 `line` / `eraser`。
- 修复 `renderHomeTools()` 在未打开文档时无响应的问题。
- 修复 `closeDoc()` 误保存当前激活文档而非待关闭文档的问题，以及 `saveDoc()` 未剔除已烘焙 `BAKED_TYPES` 注释的问题。
- 修复 `loadExistingAnnots()` 遗漏 `Circle` 映射及无法通过 `/NM` 识别 MiniPDF 自有注释的问题。
- 修复 `viewer.mjs` `finishAnnotMove()` 在缩放/旋转下使用错误位移换算的问题。
- 修复多行 `underline` / `strikeout` 渲染与冗余空 `<svg>` 容器问题。
- 修复 `buildFormLayer()` 文本框缺少 `input` 监听、`applyFontSize()` 未同步 `S.textStyle.fontSize`、`applySnapshot()` 撤销/重做提示文案固定、`pickImage()` 缺少 `cancel` 监听的问题。
- 修复 `viewer.mjs` `build()` 在垂直滚动条出现前计算缩放导致 `ResizeObserver` 二次重算，以及仅依赖 `requestAnimationFrame` 在窗口失焦/节流时首屏 `rendered: 0`（`measure` 场景偶发 `measured: false`）的竞态。

### 明确未实现（引擎/环境边界，不做假功能）

- AES/RC4 加密写入（`pdf-lib` 不支持加密写入）。
- OCR 文字识别（`ScanDocAutomaticOCR`，未接入 OCR 引擎）。
- Word/Excel/PPT 互转与正文流式重排。
- 云协作与 PKI 数字证书签名。

### 实测验证结果（`MINIPDF_SMOKE`，均 `ok: true`、无 `BOOT_ERRORS`）

| 场景 | 关键实测读数 |
|---|---|
| `read` | `pages: 5`, `rendered: 2`, `toolCard: 20`, `savedBytes: 10741` |
| `edit` | `boxCreated: 1`, `imageXObjects: 3`, `narrow: {wideHeight: 51.5, narrowHeight: 67.4}`, `savedBytes: 21638` |
| `text-props` | `size.h: 67.4`, `color.px: [232,69,60]`, `finalViewInk: 10870`, `savedBytes: 36541` |
| `img-props` | `flipH: true`, `rotate: 90`, `rectSwap: [132,33] -> [33,132]`, `xobjects: 1`, `savedBytes: 11389` |
| `measure` | `measured: true`, `label: "50.27 mm"`, `badge: "50.27 mm"`, `rendered: 2`, `scale: 1.263`, `annotEls: 1`, `savedAnnots: 1` |
| `redact` | `textBefore: 767`, `textAfter: 0`, `redactedBytes: 88592` |
| `savedview` | `bakedAnnots: ["Highlight","Underline","StrikeOut","Text","Ink","Square","Line"]`, `savedAnnots: 7` |
| `forms` | `formInputs: 3`, `savedFieldValue: "Ada Lovelace"`, `libFieldValue: "Ada Lovelace"`, `rendered: 5` |
| `acrobat-ext` | `circleSaved: true`, `stampXObjects: 1`, `wmHfXObjects: 3`, `cropBox: [595,842] -> [555,782]`, `rendered: 2`, `annotEls: 2` |
| `v2-bugs` | `zoomIncreased: true`, `modalCancelNull: true`, `barToolCount: 14`, `barBadIcons: []`, `multiUlSegs: 2`, `ownRemovable: true`, `savedAnnots: 2` |
| `v2-ui` | `toolsViewOn: true`, `tcSections: 4`, `tcCards: 18`, `homeViewOn: true`, `subbarVisible: true`, `subbarBtns: 14`, `spreadActive: true`, `orgGridCards: 5` |
| `v2-features` | `markXObjects: 2`, `lineSaved: true`, `bgTextPreserved: true`, `bgContentsIsArray: true`, `batesXObjects: 1`, `formTextBack: "Alice"`, `formCheckBack: true`, `pdfjsFieldNames: ["v2User","v2Agree"]`, `blankPages: 2`, `compareChangedPages: 5`, `sanitizedTitle: ""` |
