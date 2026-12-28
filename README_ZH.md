<p align="left">
  <img src="./apps/desktop/public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

一个本地优先的**桌面端 + 移动端双端统一**个人知识工作台（Monorepo），核心思路始终只有两件事：**快速无感记录**，以及**随时重新整理**。

[![CI](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml/badge.svg)](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/weeryee666233/Lumir?include_prereleases&label=release)](https://github.com/weeryee666233/Lumir/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[English](./README.md) | 简体中文

<p align="center">
  <img src="./docs/desktop/images/board.png" alt="Lumir 自由白板视图：嵌套分区与带关系词连线" width="100%" />
</p>

---

## Monorepo 双端融合架构

项目采用主流大厂/开源标准的 `pnpm` Workspace Monorepo 架构，将 **桌面端（Tauri 2 + React + MCP）** 与 **移动端（Capacitor 8 + Android + React）** 统一在同一仓库下，共享无框架核心内核 `@lumir/core`：

```text
├── packages/
│   └── core/          # @lumir/core — 双端共享单一真相层（Schema v5 领域层 / AI 引擎 / 同步合并 / 检索 / 纯工具）
├── apps/
│   ├── desktop/       # @lumir/desktop — 桌面工作台（React + Vite + Tauri 2 Rust 后端 + 内置 MCP 服务）
│   └── mobile/        # @lumir/mobile  — 移动与 Android 客户端（React + Vite + Capacitor 8 原生壳）
├── deploy/            # 自建同步服务端模板（WebDAV / MinIO S3 / Cloudflare Worker）
├── docs/              # 统一文档中心（架构 / 产品 / 设计 / 双端同步规范 + desktop/ 与 mobile/ 子目录）
└── AGENTS.md          # 双端同步开发与验收工程契约
```

核心数据模型、迁移、三方同步合并、检索、AI 引擎与导出格式化只需在 `packages/core` 修改一次，双端立即同步生效。

---

## 为什么做 Lumir

1. **先无感记下来，别在写的时候纠结分类**  
   桌面端随时按 `⌘N` / `Ctrl+N` 呼出随手记，敲两句按 `⌘↵` 即存；移动端通过底部常驻速记入口单手落笔。顺手打个 `#标签` 即可，支持网页剪藏、模板库，看 PDF 也可以直接钢笔/荧光笔批注并框选摘录成卡片。

<p align="center">
  <img src="./docs/desktop/images/quick-capture.png" alt="在时间流上方呼出随手记弹窗" width="100%" />
</p>

2. **需要时再反复重组，改一处双端全局同步**  
   每张卡片在主库只存一份，可同时投影到**自由白板**（嵌套分区、磁吸归组、关系连线、手写墨迹、自动整理）、**思维导图**、**多列看板**（含待办勾选列）、**PDF 空间**、**知识图谱**、**知识地图（语义缩放版图）**、**日历 / 任务中心 / FSRS 间隔复习 / 数据库表格**，整理顺后可一键拼装成长文导出 Markdown、Word（`.docx`）、图片、PDF 或 `.lumir` 无损归档。

<p align="center">
  <img src="./docs/desktop/images/mindmap.png" alt="思维导图视图：彩虹分支、状态轻标与挂载卡片" width="100%" />
</p>

<p align="center">
  <img src="./docs/desktop/images/split-ai.png" alt="宽屏三栏并排：白板画布、BlockNote 伴随编辑、反向链接与 Lumir AI" width="100%" />
</p>

---

## 核心能力（桌面端 ↔ 移动端同步演进）

- **快速记录与秒级检索** — 随手记、收集箱、轻量行内 `#标签`、12 周热力图、模板库、网页剪藏与万卡级 BM25 全文秒搜（`⌘K`）。
- **多态空间与结构视图** — 白板、导图、看板、PDF 离线批注与摘录（最高 120MB）、知识图谱、语义缩放知识地图、日历、全局待办、数据库表格与 FSRS 间隔复习。
- **富文本与双链** — BlockNote 编辑器，支持 KaTeX 数学公式、表格、代码块、文档内手写墨迹块、`[[卡片]]` 引用、全文内嵌与反向链接。
- **可控的 Lumir AI（`⌘J` / `Ctrl+J`）** — 内置离线兜底引擎，并支持 OpenAI / Claude / DeepSeek / Ollama；提供向量/语义混合检索、AI 知识园丁、闪卡生成、编辑器内联 AI 与可撤销的结构化提案。
- **跨端无损同步（Desktop ↔ Mobile）** — 双端共享实体级三方自动合并引擎（`mergeCrystalDb`），支持 **WebDAV 增量同步**（坚果云 / Nextcloud / Alist / 群晖）、**S3 对象存储同步**（Cloudflare R2 / AWS S3 / MinIO）与离线 **`.lumir` 完整备份包**；仓库自带 [`deploy/self-hosted-sync/`](./deploy/self-hosted-sync/README.md) 一键自建同步模板。
- **端侧原生增强**：
  - **桌面端（`apps/desktop`）**：本地透明 Vault 文件夹（`.lumir/db.json` + `notes/**/*.md` 实时 Markdown 镜像 + 按小时轮转备份）、多标签分栏工作台，以及内置本机 **Streamable HTTP MCP 服务**（`http://127.0.0.1:14410/mcp` + `apps/desktop/scripts/lumir-mcp-stdio.mjs`），供 Antigravity / Cursor / Claude 等外部智能体实时操控。
  - **移动端（`apps/mobile`）**：移动优先三栏导航（卡片 / 视图 / 我的）、Android 15+/16 Edge-to-Edge 安全区适配、原生 Android `WebDavPlugin`（无 CORS 限制）、手势交互与系统分享面板。

---

## 本地运行与构建

环境要求：**Node.js 20+** 与 **pnpm 10+**。
- 运行或打包桌面原生客户端需安装 **Rust** 及 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)；
- 打包 Android APK 需安装 **JDK 17+** 与 **Android SDK**。

```bash
pnpm install

# 启动开发服务器
pnpm dev:desktop      # 桌面端网页预览 http://127.0.0.1:1440
pnpm dev:mobile       # 移动端网页预览 http://127.0.0.1:1430
pnpm tauri:dev        # 启动 Tauri 2 原生桌面窗口

# 全仓质量门禁（双端同步校验）
pnpm check            # TypeScript 严格类型检查（core + desktop + mobile）
pnpm test             # 双端全部 Vitest 单元测试与跨端同步互通测试
pnpm test:rust        # 桌面 Rust 后端单元测试（apps/desktop/src-tauri）
pnpm build            # 双端前端生产构建（desktop + mobile）

# 原生端打包
pnpm tauri:build      # 打包桌面端安装包（Windows / macOS / Linux）
pnpm android:sync     # 构建移动端 dist/ 并同步至 apps/mobile/android
pnpm android:apk      # 同步并编译 Android Debug APK
```

---

## 文档导航与参与贡献

- [文档总索引](./docs/README.md) — 共享文档、桌面端文档与移动端文档全览
- [架构说明](./docs/ARCHITECTURE.md) — Monorepo 目录结构、Schema v5、本地 Vault 与 Android 原生桥接
- [双端同步开发规范](./docs/DUAL_PLATFORM_SYNC.md) — 功能对齐矩阵与双端同步修改 SOP
- [工程与智能体规范](./AGENTS.md) — 双端代码边界与必跑验证命令
- [贡献指南](./CONTRIBUTING.md) · [更新日志](./CHANGELOG.md) · [安全说明](./SECURITY.md)

## 协议

[MIT](./LICENSE)
