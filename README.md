<p align="left">
  <img src="./apps/desktop/public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

A local-first **Desktop & Mobile** PKM workspace monorepo built around two habits: **capturing thoughts with zero friction**, and **reorganizing them whenever you actually need to**.

[![CI](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml/badge.svg)](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/weeryee666233/Lumir?include_prereleases&label=release)](https://github.com/weeryee666233/Lumir/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

English | [简体中文](./README_ZH.md)

<p align="center">
  <img src="./docs/desktop/images/board.png" alt="Lumir whiteboard workspace with nested sections and labeled connections" width="100%" />
</p>

---

## Monorepo Architecture (Desktop + Mobile + Shared Core)

Lumir unifies **Desktop (Tauri 2 + React + MCP)** and **Mobile (Capacitor 8 + Android + React)** in a standard `pnpm` workspace monorepo around a single framework-free shared kernel (`@lumir/core`):

```text
├── packages/
│   └── core/          # @lumir/core — Shared domain (Schema v5), AI engine, storage, i18n, pure libs
├── apps/
│   ├── desktop/       # @lumir/desktop — React + Vite + Tauri 2 (src-tauri/) + Built-in MCP Server
│   └── mobile/        # @lumir/mobile  — React + Vite + Capacitor 8 + Android native shell (android/)
├── deploy/            # Self-hosted sync templates (WebDAV/dufs, S3/MinIO, Cloudflare Worker)
├── docs/              # Unified docs (ARCHITECTURE, PRODUCT, DESIGN, DUAL_PLATFORM_SYNC, desktop/, mobile/)
└── AGENTS.md          # Dual-platform engineering & synchronization contract
```

Changes to domain logic, Schema v5 migrations, 3-way sync merge, AI retrieval/gardener, and formatting utilities happen **once** in `packages/core` and automatically power both Desktop and Mobile.

---

## The Idea Behind Lumir

1. **Capture first, think about structure later**  
   On desktop, hit `⌘N` / `Ctrl+N` from anywhere and save with `⌘↵`; on mobile, write directly from the persistent bottom quick-capture bar. Tag inline with `#tag` if you want, clip web pages, or marquee-excerpt any PDF region with your pen annotations attached.

<p align="center">
  <img src="./docs/desktop/images/quick-capture.png" alt="Quick capture modal over the note timeline" width="100%" />
</p>

2. **Reorganize freely without touching the original note**  
   Every card is stored once in its primary library and can be projected simultaneously into **Whiteboards** (nested sections, labeled links, freehand ink, auto-organize), **Mind Maps**, **Kanban Boards** (with todo columns), **PDF Workspaces**, **Knowledge Graph**, **Knowledge Atlas (semantic-zoom map)**, **Calendar**, **Tasks Hub**, **Database Table**, and **FSRS Flashcards**. Assemble any view into a linear document and export to Markdown, Word (`.docx`), image, PDF, or `.lumir` lossless archive.

<p align="center">
  <img src="./docs/desktop/images/mindmap.png" alt="Mind map view with rainbow branches and mounted cards" width="100%" />
</p>

<p align="center">
  <img src="./docs/desktop/images/split-ai.png" alt="Wide-screen split view with whiteboard, BlockNote editor, backlinks, and Lumir AI" width="100%" />
</p>

---

## Key Capabilities (Synced Across Desktop & Mobile)

- **Frictionless capture & search** — Global quick capture (`⌘N` on desktop / bottom bar on mobile), inbox, inline `#tags`, 12-week heatmap, note templates, web clipper, and sub-millisecond BM25 full-text search (`⌘K`).
- **Spatial & structured views** — Whiteboards, Mind Maps, Kanban, PDF Ink & Excerpting (up to 120 MB offline), Knowledge Graph, Semantic-Zoom Knowledge Atlas, Calendar, Tasks Hub, Database Table, and FSRS Spaced Repetition.
- **Rich editor & backlinks** — BlockNote editor with KaTeX math, tables, code blocks, checklists, inline ink drawing, `[[card]]` links, transclusion, and backlinks.
- **Controllable Lumir AI (`⌘J` / `Ctrl+J`)** — Offline fallback engine plus OpenAI / Claude / DeepSeek / Ollama; hybrid semantic/vector retrieval, AI Knowledge Gardener, flashcard generation, inline editor AI, and undoable proposals.
- **Lossless Cross-Platform Sync (Desktop ↔ Mobile)** — Entity-level 3-way auto-merge (`mergeCrystalDb`) over **WebDAV** (Nutstore, Nextcloud, Alist, Synology, `dufs`), **S3** (Cloudflare R2, AWS S3, MinIO), or offline **`.lumir` archives**, plus self-hosted templates in [`deploy/self-hosted-sync/`](./deploy/self-hosted-sync/README.md).
- **Platform-Native Strengths**:
  - **Desktop (`apps/desktop`)**: Local transparent Vault folder (`.lumir/db.json` + live `notes/**/*.md` YAML-frontmatter mirror + hourly backups), multi-pane split workbench, and built-in localhost **Streamable HTTP MCP Server** (`127.0.0.1:14410/mcp` + `apps/desktop/scripts/lumir-mcp-stdio.mjs`) for external AI agents.
  - **Mobile (`apps/mobile`)**: Mobile-first three-tab navigation (`Cards / Views / Me`), Android 15+/16 Edge-to-Edge safe-area insets, native Android `WebDavPlugin` (CORS-free), touch gestures, and native Android system share sheet.

---

## Running Locally

Prerequisites: **Node.js 20+** and **pnpm 10+**.
- For native Desktop (`tauri:dev` / `tauri:build`): **Rust** and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).
- For native Android (`android:apk`): **JDK 17+** and **Android SDK**.

```bash
pnpm install

# Development servers
pnpm dev:desktop      # Desktop Web UI on http://127.0.0.1:1440
pnpm dev:mobile       # Mobile Web UI  on http://127.0.0.1:1430
pnpm tauri:dev        # Native Tauri 2 Desktop window

# Quality gates (run across all workspaces)
pnpm check            # TypeScript check (@lumir/core + @lumir/desktop + @lumir/mobile)
pnpm test             # Vitest unit & cross-platform interop tests (desktop + mobile)
pnpm test:rust        # Rust backend tests (apps/desktop/src-tauri)
pnpm build            # Production builds (desktop + mobile)

# Native packaging
pnpm tauri:build      # Desktop installer (Windows / macOS / Linux)
pnpm android:sync     # Build mobile dist/ and sync into apps/mobile/android
pnpm android:apk      # Sync and assemble Android debug APK
```

---

## Docs & Contributing

- [Documentation Index](./docs/README.md) — Complete map of shared, desktop, and mobile docs
- [Architecture Guide](./docs/ARCHITECTURE.md) — Monorepo topology, Schema v5, Vault & Android internals
- [Dual-Platform Sync Guide](./docs/DUAL_PLATFORM_SYNC.md) — Feature parity matrix & synchronized dev workflow
- [Agent & Engineering Rules](./AGENTS.md) — Mandatory dual-platform rules & verification commands
- [Contributing](./CONTRIBUTING.md) · [Changelog](./CHANGELOG.md) · [Security Policy](./SECURITY.md)

## License

[MIT](./LICENSE)
