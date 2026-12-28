# Lumir · 统一视觉与双端交互规范（Desktop & Mobile）

> 本规范与双端样式实现（`apps/desktop/src/styles/app.css`、`apps/mobile/src/styles/app.css` 及各端 `editor.css`）保持同步。移动端更细粒度的手势与组件契约另见 [docs/mobile/DESIGN.md](./mobile/DESIGN.md) 与 [docs/mobile/NAVIGATION-V10.md](./mobile/NAVIGATION-V10.md)。

---

## 1. 共享视觉语言

- **视觉定位**：**操作型知识工作台（Operate）**——服务于长时间的记录、归库、画布推演、PDF 摘录与深度写作。
- **核心视觉世界**：**暖档案纸底 + 纯白信笺卡面 + 克制墨色字 + 冰川蓝主强调**（支持双端一致的浅纸 / 护眼暖纸 / 暗夜三主题与中英双语）。
- **表达重点**：精确的排版步进、发丝线分隔、等宽数字（`tabular-nums`）、零噪音卡片表面与克制的交互动效。

### 色彩 Token（双端统一）

| 类别 | Token | 色值 | 用途 |
| --- | --- | --- | --- |
| 纸面 | `--color-paper` / `paper-deep` | `#f7f5f0` / `#f0ede6` | 工作台主暖纸底 / 侧栏与次级表面 |
| 卡片与舞台 | `--color-surface` / `stage` | `#ffffff` / `#e7e4dc` | 卡片、编辑器纸面 / 画布与 PDF 舞台底 |
| 分隔线 | `--color-line` / `line-soft` / `line-strong` | `#e5e2da` / `#eeebe4` / `#d5d0c4` | 1px 发丝线与描边 |
| 主墨色 | `ink-950` ～ `ink-700` | `#14171b` ～ `#3a4048` | 标题、正文、强操作 |
| 次墨色 | `ink-500` / `ink-400` | `#5b6472` / `#646c79` | 摘要、元信息、占位符（对比度 ≥4.5:1） |
| 主强调（冰川蓝） | `accent-700` / `600` / `500` / `50` | `#075985` / `#0369a1` / `#0284c7` / `#f0f9ff` | 主按钮、选中态、双链胶囊、`#标签` 微底 |
| 语义色 | `jade-600` / `amber-800` / `rose-600` | 玉绿 / 琥珀 / 玫瑰 | 活动度与已保存 / 收集箱与高亮 / 删除与错误 |

### 字体与排版（双端统一）
- **正文**：`'Inter Variable'` + 中文字体栈（PingFang SC / Hiragino Sans GB / Microsoft YaHei / Noto Sans SC）；支持字体偏好切换（`prefs.fontMode`）。
- **数字与代码**：`'JetBrains Mono Variable'` + `tabular-nums`。

---

## 2. 双端信息架构与交互适配

### 桌面端骨架（`apps/desktop`）
```text
┌ DesktopTopbar ─ 品牌 · 导航历史 · 面包屑 · 全局搜索 ⌘K · ＋随手记 ⌘N · 伴随栏 ⌘J ────────────┐
│ DesktopSidebar (可拖拽宽度) │ WorkspaceTabBar + 中央主工作区 <main>   │ DesktopRightDock      │
│ · 起始页/收集箱/全部笔记    │ · 卡片流 / 任务 / 日历 / 间隔复习        │ · Side-Peek 伴随编辑  │
│ · 高频工具（含知识地图）    │ · 白板 / 导图 / 看板 / PDF / 拼装        │ · 信息与反向链接      │
│ · 主库多层树 + 嵌套标签树   │ · 知识图谱 / 知识地图 / 整页文档         │ · Lumir AI / 宽屏双栏 │
├ DesktopStatusbar ─ 本地保存状态（Vault/本机）· 主库与卡片统计 · 快捷提示 ──────────────────────┤
```
- **交互重心**：键盘流（`⌘N` / `⌘K` / `⌘J` / `⌘⇧J` / `⌘\` / `⌘,` / `Esc`）、多标签页与分栏共现、hover 浮现低频操作。

### 移动端骨架（`apps/mobile`）
```text
┌ TopHeader (含 Android Edge-to-Edge 安全区) ─ 选库抽屉触发 · 搜索 · 视图/操作菜单 ────────────┐
│ FolderBar (库内文件夹轻筛选条，卡片页)                                                        │
│ <main> · 卡片流（左滑快捷操作）/ 空间视图画布（双指缩放+卡片仓）/ 我的（复盘热力图+设置）     │
│        · 平板宽屏自动启用 Side-Peek 伴随编辑                                                  │
├ BottomNav (三栏：卡片 / 视图 / 我的) + 常驻底部 QuickCapture 速记条 ──────────────────────────┤
```
- **交互重心**：单手拇指可达、底部 Sheet 抽屉、左滑卡片操作、看板长按抬升拖拽、边缘右滑返回（`useEdgeSwipeBack`）与原生 Android 系统栏自适应（`SystemChromePlugin` + `MainActivity` WindowInsets）。

---

## 3. 共享组件与细节规范

- **零噪音卡片（`CardView`）**：列表态只留标题、一行淡摘要与必要元信息（最后编辑时刻、跨库标、最多 2 个可点击 `#标签`）。
- **轻量行内 `#标签`（`.lumir-inline-tag`）**：编辑态通过 ProseMirror `Decoration.inline` 非破坏性高亮，读态复用相同词法与样式；输入 `#` 自动联想已有高频标签且自动避让 `# ` / `##` 标题。
- **空间视图**：白板（嵌套 Section、磁吸、关系连线、墨迹层）、思维导图（彩虹分支、样式面板、卡片叶子）、看板（待办勾选列）、PDF 空间（墨迹批注 + 框选摘录）与知识地图（语义缩放版图）在双端保持一致的视觉与数据语义。
