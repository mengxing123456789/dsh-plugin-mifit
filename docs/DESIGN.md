# 设计规范

一套「克制」的深色界面：信息密度高、层级靠字重与留白而不是靠色块，强调色只有一个。

## 1. 设计令牌

所有颜色、圆角、字号都是 CSS 变量，挂在 `.mifit-root` 上；亮色主题用 `[data-mifit-theme="light"]` 覆盖同名变量。宿主主题变化由 `MutationObserver` 同步，不需要重载。

### 颜色（深色为默认）

| 令牌 | 深色 | 亮色 | 用途 |
| --- | --- | --- | --- |
| `--mf-surface` | `#1b1e26` | `#ffffff` | 胶囊、菜单、面板底色 |
| `--mf-surface-2` | `#20242e` | `#f6f7f9` | 卡片内嵌块、表格头部 |
| `--mf-surface-3` | `#232733` | `#eef0f4` | 分段控件轨道、代码块 |
| `--mf-text` | `#edf0f5` | `#191d24` | 主文本 |
| `--mf-text-2` | `#a4abba` | `#5a6472` | 次级文本、标签 |
| `--mf-text-3` | `#6e7688` | `#8b93a1` | 弱化文本、单位、时间戳 |
| `--mf-border` | `rgba(255,255,255,.10)` | `rgba(17,24,39,.12)` | 常规描边 |
| `--mf-border-strong` | `rgba(255,255,255,.18)` | `rgba(17,24,39,.22)` | hover / 聚焦描边 |
| `--mf-accent` | `#ff7a29` | `#c2410c` | 唯一强调色：主按钮、选中态、曲线 |
| `--mf-on-accent` | `#201206` | `#ffffff` | 强调底上的文字 |
| `--mf-accent-weak` | `rgba(255,122,41,.16)` | 同比例 | 选中底、标签底 |
| `--mf-ok / --mf-warn / --mf-err` | `#3ddc97 / #f2b13c / #ff7b7b` | 略深 | 状态色，只用于文字与 1px 点 |
| `--mf-hover` | `rgba(255,255,255,.06)` | `rgba(17,24,39,.05)` | 行 hover |
| `--mf-shadow` | `0 18px 48px rgba(0,0,0,.52), 0 2px 8px rgba(0,0,0,.32)` | 更浅 | 面板投影 |

数据可视化另有六支曲线色：`--mf-c-green / -amber / -red / -cyan / -teal / -blue`，用于心率区间、睡眠分期、海拔。

### 尺度

| 令牌 | 值 | 说明 |
| --- | --- | --- |
| `--mf-r-sm / -md / -lg` | `6 / 10 / 14px` | 控件 / 卡片 / 面板 |
| `--mf-fs-1 … -5` | `10.5 / 11.5 / 12.5 / 13.5 / 16px` | 单位 / 标签 / 正文 / 强调 / KPI 主值 |

字重只有三档：`400` 正文、`500` 标签、`600` 标题与主值。不出现 `700`，避免和宿主的对话正文抢层级。

字体：`ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif`；数字一律 `font-variant-numeric: tabular-nums`，让表格与 KPI 按位对齐。

## 2. 组件

| 类名 | 角色 |
| --- | --- |
| `.mf-chip` | 输入框上方的胶囊：`__dot` 状态点、`__name` 标题、`__meta` 时间、`__sep` 分隔、`__caret` 展开箭头 |
| `.mf-menu` | 胶囊展开的浮层：`__label` 分组名、`__item` 行、`__hint` 右侧说明、`__sep` 分隔线 |
| `.mf-panel` | 主面板：`__head`（`__ident` + `__mark` + `__title` + `__sub` + `__actions`）、`__body`（滚动区） |
| `.mf-card` | 内容卡：`__head` / `__title` / `__meta` / `__foot`；`is-focus` 时左侧出现 2px 强调条 |
| `.mf-kpis` / `.mf-kpi` | 三列 KPI 网格 / 单块（`__label`、`__value`、`__sub`） |
| `.mf-table` | 记录表：`thead .mf-head`（横滑）、`tbody tr`、展开行 `.mf-detail` |
| `.mf-btn` | 按钮：`is-primary`、`is-quiet`、`is-icon`、`is-sm`、`is-danger` |
| `.mf-seg` | 分段控件：轨道 + 选中块（`is-primary` 在轨道内改为强调弱底） |
| `.mf-input` | 输入框（`is-sm` 用于内联日期） |
| `.mf-badge` | 状态标签，`[data-tone]` = `ok / warn / err / muted` |
| `.mf-note` / `.mf-err` / `.mf-dim` / `.mf-muted` | 说明 / 错误 / 弱化 / 更弱 |
| `.mf-bar` | 进度条（同步） |
| `.mf-toast` | 浮动提示：`__row`、`__text`、`__dot`、`__close`、`__age`；用 `data-tone`、`data-pinned`、`data-busy` 控制形态 |
| `.mf-spin` | 十段旋转器，用 `◌` 加 `steps()` 动画 |

## 3. 交互规则

### 胶囊与菜单

- 胶囊高度 22px，圆角 999px，左边一个 6px 状态点：`ok` 绿、`warn` 黄、`err` 红、`busy` 走呼吸动画。
- 菜单必须 `createPortal` 到 `document.body`：宿主 composer 容器有 `transform`，在里面 `position: fixed` 会以它为包含块，表现是「点一下菜单闪到屏幕最右边」。
- 菜单打开后点外部、按 `Esc`、点菜单项都会关闭；`↑ ↓ Enter` 可用。

### 面板

- 宽 `min(760px, calc(100vw - 40px))`，最大高 `min(72vh, 640px)`，头固定、体滚动。
- 滚动超过 120px 时头部出现「↑ 顶部」，点击平滑回顶。
- 出现/消失用 120–160ms 的透明度 + 1px 位移，不做缩放（缩放会让密集文字发虚）。

### 浮动提示（toast）

| 状态 | 停留 | 关闭方式 |
| --- | --- | --- |
| 普通 | 3s 自动消失 | 点一下钉住；点 ✕ 立即关 |
| 钉住（`data-pinned="true"`） | 不自动消失 | 点 ✕，或 `Esc` |
| 进行中（`data-busy="true"`） | 一直显示到结束，文案带「已用 Ns」 | 结束后按普通规则计 3s |
| 失败（`data-tone="err"`） | 6s | 同普通 |

同一类消息（`kind`）只保留一条：新的覆盖旧的并重置计时，避免连点刷屏。

### 空状态与错误

- 空状态：一句标题（`mf-empty__title`）+ 一句可操作的建议，不给插画。
- 错误：一行红字 + 一个重试按钮，错误原文放在 `title` 里，不铺整段堆栈。

## 4. 主题

`useHostTheme()` 读 `<html data-theme>`，映射到 `data-mifit-theme="dark|light"`；同时监听 `prefers-color-scheme` 作为兜底。没有宿主主题时默认深色。

## 5. 可访问性

- 胶囊是 `button` 且带 `aria-expanded`；菜单是 `role="menu"`，项是 `role="menuitem"`。
- 面板是 `role="dialog"` + `aria-modal="false"`（不抢焦点），`Esc` 关闭。
- 所有状态点都有文字兜底（`aria-label`），不只靠颜色。
- 焦点环用 `--mf-focus`，不删除 `outline`。
