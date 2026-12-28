# Contributing to Lumir

Thank you for contributing to **Lumir**! Lumir is a **pnpm workspace monorepo** unifying **Desktop (`apps/desktop`)**, **Mobile (`apps/mobile`)**, and their shared kernel (**`packages/core`**).

---

## Development Setup

### Prerequisites

- **Node.js** 20+ (LTS recommended) and **pnpm** 10+
- **Rust** toolchain (`rustup` / `cargo`) + [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) — only required if running or editing `apps/desktop/src-tauri/`
- **JDK 17+** & **Android SDK** — only required if compiling native Android APKs in `apps/mobile/android/`

### Common Monorepo Commands

```bash
pnpm install          # Install & link all workspace packages
pnpm dev:desktop      # Start desktop web dev server (http://127.0.0.1:1440)
pnpm dev:mobile       # Start mobile web dev server  (http://127.0.0.1:1430)
pnpm tauri:dev        # Start native Tauri 2 desktop window
pnpm check            # TypeScript check across @lumir/core, @lumir/desktop, and @lumir/mobile
pnpm test             # Run Vitest unit tests across desktop & mobile
pnpm test:rust        # Run Rust unit tests in apps/desktop/src-tauri
pnpm build            # Type check + production bundles for desktop & mobile
pnpm android:sync     # Build mobile frontend and sync into apps/mobile/android
```

---

## Coding & Dual-Platform Guidelines

See [AGENTS.md](./AGENTS.md) and [docs/DUAL_PLATFORM_SYNC.md](./docs/DUAL_PLATFORM_SYNC.md) for the complete dual-platform contract. Key rules:

1. **Single Source of Truth (`packages/core`)**: Put all pure domain types, ops, selectors, migrations, 3-way sync merge logic, AI modules, and pure formatting utilities in `packages/core/src/`. Never duplicate shared logic across `apps/desktop` and `apps/mobile`.
2. **Synchronized Dual-Platform Changes**: When adding or changing user-facing features, wire both `apps/desktop` and `apps/mobile` (adapting interaction patterns to desktop vs. touch) unless the feature is explicitly platform-exclusive (e.g., Tauri local Vault / MCP server, or Capacitor Android system bars).
3. **Preserve Domain Invariants**: Any mutation in `packages/core/src/domain/ops.ts` or migration in `packages/core/src/domain/migrate.ts` must keep `checkInvariants(db)` returning `[]`.
4. **Local-First & Offline-Safe**: Core editing, search, views, PDF reading, and local fallback AI must work offline. Guard native calls behind `isTauriRuntime()` or Capacitor runtime checks so browser previews and Vitest runs never throw.
5. **Zero Unsafe Evaluation**: Never introduce `eval()` or `new Function()` (use `@lumir/core/lib/safeFormula`).
6. **Security on Native Paths**: Any path or remote filename handled in `apps/desktop/src-tauri/src/` or `apps/mobile/android/` must be sanitized against directory traversal.

---

## Submitting a Pull Request

1. Fork the repository and create a branch from `main`.
2. Verify all gates pass before opening a PR:
   - `pnpm check`
   - `pnpm test`
   - `pnpm build`
   - `pnpm test:rust` (if `apps/desktop/src-tauri/` was touched)
   - `pnpm android:sync` (if `apps/mobile/` or Capacitor plugins were touched)
3. Note in the PR description how both Desktop and Mobile were updated or why a change is platform-exclusive.

## Third-Party Licenses Note

Lumir is licensed under the **MIT License**. Note that `@blocknote/*` is licensed under **MPL-2.0**. Do not copy MPL-2.0 source code directly into Lumir's files without complying with MPL-2.0 file-level requirements.
