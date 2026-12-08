# 设计规范

一套「仪表读数」式的深色界面：信息靠字号、字距与 1px 细线建立层级，不靠卡片色块堆叠；
整屏只有一个强调色，只出现在「此刻可操作」的那一处。亮色主题用同名变量覆盖，结构完全一致。

## 1. 设计令牌

所有颜色、圆角、字号都是 CSS 变量，挂在 `.mifit-root` 上；亮色主题用
`[data-mifit-theme="light"]` 覆盖同名变量。宿主主题变化由 `MutationObserver` 同步，不需要重载。

### 颜色（深色为默认）

| 令牌 | 深色 | 亮色 | 用途 |
| --- | --- | --- | --- |
| `--mf-surface` | `#101216` | `#ffffff` | 胶囊、菜单、面板底色 |
| `--mf-surface-2` | `#171a20` | `#f7f8fa` | 表头、展开行、输入框 |
| `--mf-surface-3` | `#1f232b` | `#eef0f4` | 分段控件选中块、按下态 |
| `--mf-text` | `#eef1f6` | `#15181d` | 主文本 |
| `--mf-text-2` | `#a8b0bf` | `#59616e` | 次级文本、说明 |
| `--mf-text-3` | `#8a93a4` | `#6b7480` | 标签、单位、时间戳（深色 5.9:1 / 亮色 4.8:1，小字也达标） |
| `--mf-border` | `rgba(255,255,255,.09)` | `rgba(17,24,39,.11)` | 常规细线 |
| `--mf-border-strong` | `rgba(255,255,255,.17)` | `rgba(17,24,39,.21)` | 悬停 / 面板描边 |
| `--mf-accent` | `#ff7a29` | `#c2410c` | 唯一强调色：主按钮、当前行标记、进度条 |
| `--mf-on-accent` | `#190d04` | `#ffffff` | 强调底上的文字 |
| `--mf-accent-weak` | `rgba(255,122,41,.14)` | `rgba(194,65,12,.09)` | 图标底、选中底 |
| `--mf-ok / --mf-warn / --mf-err` | `#4ade9f / #f2b13c / #ff8080` | 深一档 | 状态色，只用于文字与 6px 圆点 |
| `--mf-hover` | `rgba(255,255,255,.05)` | `rgba(17,24,39,.04)` | 行 / 按钮悬停 |
| `--mf-shadow` | `0 18px 44px -14px rgba(0,0,0,.72)` | 更浅 | 面板、菜单（带偏移的软投影） |

数据可视化另有六支曲线色：`--mf-c-green / -amber / -red / -cyan / -teal / -blue`。

### 尺度

| 令牌 | 值 | 说明 |
| --- | --- | --- |
| `--mf-r-sm / -md / -lg` | `6 / 9 / 12px` | 控件 / 表格与结果条 / 面板与菜单 |
| `--mf-fs-1 … -5` | `10.5 / 11.5 / 12.5 / 13.5 / 15px` | 单位 / 标签 / 正文 / 标题 / 读数 |
| `--mf-track` | `.08em` | 小标签（表头、分组名）统一字距 |

字重只有三档：`400` 正文、`500` 标签、`600` 标题与读数。不出现 `700`，避免和宿主的对话正文抢层级。
字体：`ui-sans-serif, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui`；
数字一律 `font-variant-numeric: tabular-nums`，表格与读数按位对齐。

## 2. 组件

| 类名 | 角色 |
| --- | --- |
| `.mf-chip` | 输入框上方的胶囊：`__dot` 状态点、`__name` 标题、`__meta` 时间、`__sep` 分隔、`__caret` 展开箭头 |
| `.mf-menu` | 胶囊展开的浮层：`__label` 分组名、`__item` 行、`__hint` 右侧说明、`__sep` 分隔线、`__x` 关闭 |
| `.mf-panel` | 右侧抽屉：`__head`（`__ident` + `__mark` + `__title` + `__sub` + `__actions`）、`__body`（滚动区） |
| `.mf-card` | **区块**，不是卡片：无边框无底色，仅用上方 1px 细线与 18px 间距分段 |
| `.mf-kpis` / `.mf-kpi` | 指标网格：3 列（9 项正好三行），每格是 surface-2 底、9px 圆的瓷砖；标签 10.5px 在上、数值 17px/600 + 单位 10.5px 在下、补充说明 10px 截断 |
| `.mf-tiles` / `.mf-tile` | 迷你瓷砖：`auto-fill minmax(88px,1fr)` 网格，每格 surface 底 + 1px 边，标签 10.5px、数值 600、底部 3px 进度条 |
| `.mf-day-act` | 「这一天」当天课次行：时间用 tabular-nums 且压暗，行间细线（首行不加线） |
| `.mf-th-sort` | 表头排序按钮：inline-flex + nowrap，图标不换行；表头列宽用 `th:nth-child(n)` 百分比 |
| `.mf-kv` | 键值表（`is-list` 为单列） |
| `.mf-table` | 记录表：表头吸顶、行悬停 `surface-2`、展开行左侧 1px 强调线 |
| `.mf-btn` | 按钮：`is-primary`、`is-quiet`、`is-icon`、`is-sm`、`is-danger` |
| `.mf-seg` | 分段控件：`surface-2` 轨道 + `surface-3` 选中块 |
| `.mf-ico` | 统一 16×16 视图框、1.5px 描边的内联 SVG 图标（不用 unicode 字形顶替） |
| `.mf-badge` / `.mf-tag` | 状态标签 / 数据面标签，`[data-tone]` = `ok / warn / err` |
| `.mf-banner` | 结果条：色点 + 文本 + 关闭，贴在面板头部下方 |
| `.mf-toast` | 浮动提示：`__row`、`__text`、`__dot`、`__close`、`__age`；`data-tone / data-pinned / data-busy` 控制形态 |
| `.mf-bar` | 同步进度条（2px） |
| `.mf-weeks` / `.mf-weeks__col` / `.mf-weeks__bar` | 近 8 周跑量柱：8 列等宽、柱宽封顶 16px、柱高按窗口最大值归一（JS 算 px，不用百分比——百分比会被 flex 压平）；本周 `.is-now` 用强调色，悬停出 `title` |
| `.mf-kpis.is-4` | 四列瓷砖（训练卡用）；`max-width: 560px` 时回落两列 |
| `.mf-empty` / `.mf-errbox` | 空态（虚线框）/ 行内错误（红 7% 底） |

## 3. 交互规则

### 胶囊与菜单

- 胶囊 24px 高、全圆角，左侧 6px 状态点：`ok` 绿、`warn` 黄、`err` 红、`busy` 呼吸。
- 菜单必须 `createPortal` 到 `document.body`：宿主 composer 容器带 `transform`，在里面 `position: fixed` 会以它为包含块，表现为「菜单闪到屏幕最右边」。
- 菜单锚点位移走 `--mf-menu-y` 变量，动画不能覆盖它，否则会先跳位再弹回。
- 打开后点外部、按 `Esc`、点菜单项都会关闭；`↑ ↓ Enter` 可用。
- 二级页（目前只有「自动更新」）：`keepOpen` 的条目点了不关菜单，改为 `setMenuPage('auto')`；`Esc` / `←` 先退回主菜单，再按一次才关。标题左侧出现 `‹` 返回键，标题右侧写清「只存在本机」。
- 开关型条目不做复选框：右侧 hint 直接写状态（`每 60 秒 · 开` / `每 10 分钟 · 关`），点一下切换，`localStorage['mifit.prefs']` 立即落盘。
- 抬头时间是**数据新鲜度**：主菜单「同步于 HH:MM」= 最近一次云端同步完成；面板「读取于 HH:MM」= 本面板上次读数。插件版本号只在标题旁 `vX.Y.Z`，两者不要混用。

### 面板

- 右侧抽屉：`top: 52px`（让开宿主窗口按钮）、`right/bottom: 12px`、宽 `min(468px, 100vw - 24px)`。
- 头部固定、内容滚动；滚动超过 120px 出现「↑ 顶部」。
- 出现动画 220ms `cubic-bezier(.16,1,.3,1)`：透明度 + 14px 位移，不做缩放。
- 遮罩只压暗 16%，不加 `backdrop-filter`（会让整屏发虚）。

### 浮动提示（toast）

| 状态 | 停留 | 关闭方式 |
| --- | --- | --- |
| 普通 | 3s 自动消失 | 点一下钉住；点 ✕ 立即关 |
| 钉住（`data-pinned="1"`） | 不自动消失 | 点 ✕、按 `Esc`、点面板外 |
| 进行中（`data-busy="1"`） | 到结束，文案带「已用 Ns」 | 结束后按普通规则计 3s |
| 失败（`data-tone="err"`） | 6s | 同普通 |

同类消息（`kind`）只保留一条：新的覆盖旧的并重置计时。

### 类型尺度的坑（务必遵守）

`.mifit-root button, .mifit-root input, .mifit-root select` **不能写 `font: inherit` 简写**——
简写会把 `font-size` 一起重置成父级（宿主 16px），而且选择器权重 (0,1,1) 高于 `.mf-btn` (0,1,0)，
整套令牌字号就全被盖掉，按钮和菜单会「胖一圈」。只能写 `font-family: inherit`。

### 空状态与错误

- 空状态：一句标题 + 一句可操作建议，不给插画。
- 错误：一行红字 + 重试按钮；错误原文放 `title`，不铺堆栈。

## 4. 主题与浏览器表面

- `useHostTheme()` 读 `<html data-theme>`，映射到 `data-mifit-theme="dark|light"`，并监听 `prefers-color-scheme` 兜底；没有宿主主题时默认深色。
- `::selection` 用 `--mf-accent-weak`；滚动条（菜单、面板体、表格）统一 8px、`--mf-border-strong` 拇指；输入框 `::placeholder` 用 `--mf-text-3`。
- `prefers-reduced-motion: reduce` 时关闭所有动画与过渡，进度条改为静态。

## 5. 可访问性

- 胶囊是 `button` 且带 `aria-expanded`；菜单 `role="menu"`，项 `role="menuitem"`。
- 面板 `role="dialog"` + `aria-modal="false"`（不抢焦点），`Esc` 关闭。
- 状态点都有文字兜底，不只靠颜色；焦点环 `1px var(--mf-focus)` + 2px 偏移，不删 `outline`。
- 正文与标签对比度 ≥ 4.5:1（深色 `text-3` 5.9:1，亮色 4.8:1）。

### 动效纪律

- 弹出层只做**位移 + 淡入**（translateY / translateX + opacity），**不要** scale。合成层会按动画起始的缩放先光栅化，放大回 1 时文字是拉伸后的像素，笔画发虚、细线出锯齿。
- 不要常驻 will-change。它把元素永久提升为合成层，字体失去子像素抗锯齿；动画结束后应回落到普通渲染。
- 定位坐标取整。left: 1015.5px 会让人字形落在半像素上，横向笔画变灰。
- 长值一律可收缩 + text-overflow: ellipsis，不要靠容器裁切。
