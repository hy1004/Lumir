# Lumir Mobile · 环境与依赖清单（迁移到另一台电脑）

> 本项目是 **pnpm + Vite + React 19 + Capacitor 8** 的纯前端应用，没有服务端、数据库服务和 Python 运行时依赖。
> 所以**没有 requirements.txt**：Node 依赖由 [`package.json`](package.json) 声明、由 [`pnpm-lock.yaml`](pnpm-lock.yaml) 精确锁定；
> 本文件负责写清"新机器要装什么系统软件、装哪个版本、装完怎么验证"。
>
> 环境快照时间：2026-11-24 · 实测机器：Windows（Node v26.5.0 / pnpm 11.21.0）

---

## 0. 一页速查

| 组件 | 版本 | 必需性 | 说明 |
| --- | --- | --- | --- |
| **Node.js** | `>= 22.12`（本机实测 **v26.5.0**） | **必需** | Vite 7 要求 Node `^20.19` 或 `>=22.12`；`@capacitor/cli@8` 要求 `>=22`。建议装 **Node 22 LTS** 或对齐本机 26.x |
| **pnpm** | **11.21.0** | **必需** | 锁文件 `lockfileVersion: '9.0'`；仓库用 `pnpm-workspace.yaml` 配置 `onlyBuiltDependencies: [esbuild]`，**不要换成 npm / yarn** |
| **Git** | 任意 | 必需 | 克隆 / 版本管理 |
| **Microsoft Edge** | 任意（系统自带即可） | 仅验收需要 | `pnpm verify` 用 `playwright-core` 的 `channel: 'msedge'` 驱动**本机 Edge**，不下载浏览器 |
| **JDK** | **21**（Gradle 8.14.3 支持 17–24；Android Studio 自带 JBR 25 会报错） | 仅打 Android 包需要 | 本机 `JAVA_HOME` 指向 17.0.20.101，另备有 `.tmp/jdk21/jdk-21.0.13+9` |
| **Android SDK** | Platform **36** + Build-Tools **36.0.0**（`minSdk 24` / `compileSdk 36` / `targetSdk 36`） | 仅打 Android 包需要 | 另需 `platform-tools`（adb） |
| **Gradle** | **8.14.3** | 自动下载 | 由 `android/gradle/wrapper/` 提供，**不需要手装** |
| **Android Gradle Plugin** | **8.13.0** | 自动下载 | 由 `android/build.gradle` 的 `classpath` 拉取 |
| **Python + Pillow** | 3.x + `pillow` | 可选 | 只服务 `.tmp/make-android-assets.py`（生成图标 / 启动图，一次性脚本，不在仓库内） |

**一句话**：新电脑装 **Node 22+ / pnpm 11 / Git** → 复制项目（**不带** `node_modules`）→ `pnpm install --frozen-lockfile` → `pnpm check && pnpm test && pnpm build` 全绿即可开发。打 APK 再补 **JDK 21 + Android SDK 36**。

---

## 1. 复制什么、不要复制什么

### 必须复制

```
src/  tests/  scripts/  docs/  resources/  android/（不含构建产物）  index.html
package.json  pnpm-lock.yaml  pnpm-workspace.yaml
tsconfig.json  vite.config.ts  vitest.config.ts  capacitor.config.ts
README.md  .gitignore  REQUIREMENTS.md
```

> `pnpm-lock.yaml` 是版本锁定的唯一依据，**漏了它就会装到不同的小版本**，务必一起带过去。

### 不要复制（新机器会自动重建 / 属于本机环境）

| 路径 | 原因 |
| --- | --- |
| `node_modules/` | pnpm 用符号链接 + 硬链接组织，跨机器复制必坏。到新机器 `pnpm install` 重建 |
| `dist/`、`.tmp/`、`release/` | 构建产物、临时脚手架、历史 APK，全部可重建 |
| `android/.gradle/`、`android/build/`、`android/app/build/` | Gradle 缓存与产物 |
| `android/local.properties` | **含有本机 Android SDK 绝对路径**（`sdk.dir=C:\Users\admin\...`），已 gitignore，新机器要重新生成或改用 `ANDROID_HOME` |
| `android/app/src/main/assets/public/`、`capacitor.config.json`、`capacitor.plugins.json` | 由 `cap sync` 生成 |
| `.env` / `.env.*` | 本项目**不读任何环境变量**（无 `import.meta.env` 用法），DeepSeek Key 存在 IndexedDB 的 `prefs.ai` 里 |

> 最稳的做法：`git clone`（或复制 `git archive` 产物）+ 单独带上未提交的改动，然后在新机器上 `pnpm install`。
> 当前工作区有大量未提交修改，若不用 Git，就整目录复制并手动排除上表路径。

---

## 2. 新机器一次性安装（Windows / PowerShell）

```powershell
# 1) Node.js 22 LTS（或 26.x，对齐本机实测版本）
winget install OpenJS.NodeJS.LTS

# 2) pnpm：锁到 11.21.0（Node 25+ 已不再内置 corepack，优先用 npm 全局装）
npm install -g pnpm@11.21.0
pnpm -v                          # 期望 11.21.0

# 3) Git
winget install Git.Git

# 4) 仅验收需要：Microsoft Edge（Win10/11 一般已预装，免装）

# 5) 仅打 APK 需要
winget install Microsoft.OpenJDK.21
# Android SDK：装 Android Studio 最省事；或用 cmdline-tools + sdkmanager
sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
```

`pnpm` 版本不想手动对齐时，可在 `package.json` 里加 `"packageManager": "pnpm@11.21.0"`（见第 8 节）。

---

## 3. 依赖清单（直接依赖，共 26 个）

### 运行时依赖（15）

| 包 | 版本 | 用途 |
| --- | --- | --- |
| `@blocknote/core` / `@blocknote/mantine` / `@blocknote/react` | 0.57.0 | 块编辑器内核 / Mantine 皮肤 / React 绑定（打开编辑器时懒加载） |
| `@capacitor/core` / `@capacitor/android` | 8.6.2 | Capacitor 运行时与 Android 壳（WebView 直接加载 `dist/`） |
| `@capacitor/app` | ^8.1.2 | 返回键、生命周期事件 |
| `@capacitor/filesystem` | ^8.1.5 | 原生写缓存（导出 / 分享临时文件） |
| `@capacitor/share` | ^8.0.3 | 系统分享面板 |
| `@mantine/core` / `@mantine/hooks` | 9.0.2 | UI 组件、底部弹层、手势 hook |
| `react` / `react-dom` | 19.2.9 | 视图层 |
| `@fontsource-variable/inter` / `@fontsource-variable/jetbrains-mono` | 5.3.0 | 自带字体，不依赖 CDN / 离线可用 |
| `heic2any` | ^0.0.4 | iPhone HEIC 图片懒加载转 JPEG |

### 开发依赖（11）

| 包 | 版本 | 用途 |
| --- | --- | --- |
| `typescript` | 5.9.3 | 类型检查（`pnpm check`） |
| `vite` | 7.3.8 | 开发服务器 / 生产构建 |
| `@vitejs/plugin-react` | 5.2.0 | React 插件 |
| `tailwindcss` / `@tailwindcss/vite` | 4.1.18 | Tailwind v4（走 Vite 插件，无 `tailwind.config`） |
| `@types/react` / `@types/react-dom` | 19.2.18 / 19.2.7 | 类型声明 |
| `terser` | 5.46.0 | 生产压缩。**故意不用 esbuild**：部分 Windows/Node 组合下 esbuild 删临时文件被拒写（`vite:esbuild-transpile EACCES`），terser 是纯 JS 不受影响（见 `vite.config.ts`） |
| `vitest` | 3.2.7 | 单元测试（Node 环境，`tests/**/*.test.ts`，11 个文件） |
| `playwright-core` | 1.56.1 | `pnpm verify` 浏览器验收，**复用系统 Edge**，无需 `playwright install` |
| `@capacitor/cli` | 8.6.2 | `cap sync android` |

完整性由 `pnpm-lock.yaml` 保证；`pnpm install --frozen-lockfile` 若报 `ERR_PNPM_OUTDATED_LOCKFILE`，说明 `package.json` 被改过而未更新锁文件，**不要无条件跑普通 install**，先确认改动来源。

---

## 4. 装完立刻验证（按顺序，全绿再开始改代码）

```powershell
cd "D:\projects\kcrystal pkm"

pnpm install --frozen-lockfile   # 期望：Done，无 build script 警告（esbuild 已在 pnpm-workspace.yaml 放行）
pnpm check                       # 期望：tsc 0 error
pnpm test                        # 期望：11 个测试文件全绿（用例数以当次输出为准）
pnpm build                       # 期望：tsc --noEmit 通过 + vite build 产出 dist/
pnpm dev                         # http://127.0.0.1:1430
```

浏览器验收（可选，验证"迁移后行为一致"）：

```powershell
pnpm build
pnpm preview --port 4207         # 或 node .tmp/static-server.mjs dist 4207（.tmp 不入库，新机器没有）
node scripts/verify.mjs http://127.0.0.1:4207
# 期望：59/59 PASS、9 张截图写入 docs/screenshots/v10/、退出码 0、运行期 JS 错误 0
```

> `verify.mjs` 硬依赖**本机 Edge**（`chromium.launch({ channel: 'msedge' })`）。没装 Edge 会直接失败，不是代码问题。

---

## 5. Android 打包链（只在要出 APK 时需要）

```powershell
# JDK 21
$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-21.0.13+9"
# 或者写进 android/gradle.properties（不改全局环境）：
#   org.gradle.java.home=C:/Program Files/Microsoft/jdk-21.0.13+9

pnpm install
pnpm android:sync                # = pnpm build && cap sync android
cd android
.\gradlew.bat assembleDebug      # Gradle 8.14.3 自动下载；AGP 8.13.0 自动拉取
```

- **SDK 路径**：`android/local.properties` 已被 gitignore。新机器二选一——
  - 设环境变量 `ANDROID_HOME` / `ANDROID_SDK_ROOT` 指向 SDK 根目录；或
  - 重新生成 `android/local.properties`（路径里的 `:` 和 `\` 要转义）：
    `sdk.dir=C\:\\Users\\<你>\\AppData\\Local\\Android\\Sdk`
- **产物**：`android/app/build/outputs/apk/debug/app-debug.apk`
- **安装**：`adb install -r android\app\build\outputs\apk\debug\app-debug.apk`
- **签名**：debug 包用调试证书，可直接侧载；上架需自备 keystore 改 `signingConfig`。
- **版本号**：`versionName "3.2.0"` / `versionCode 9`（以 `android/app/build.gradle` 为准）。
- **原生插件**：`@capacitor/app`、`filesystem`、`share` 都是 Capacitor 8 官方插件，`cap sync` 后自动注册，无需额外 maven 配置。

---

## 6. 用户数据怎么迁移（和代码是两件事）

数据全在浏览器 **IndexedDB**（Android 壳里在 WebView 的 IndexedDB），**不在项目目录里**，复制文件夹不会带走内容：

1. 旧机器：打开应用 → **设置 → 数据 → 导出完整 JSON 备份**（`{ app, data }` 包）。
   - 备份含全部主库 / 视图 / 视图项 / 卡片；**不含 DeepSeek API Key**（`share.ts` 导出时主动置空）。
2. 新机器：先 `pnpm dev` 打开一次（会播种 v5 教程数据）→ **设置 → 数据 → 导入 JSON 备份**。
   - 导入是**整库替换**（面板内有二次确认），本机 AI Key 与界面偏好会保留。
3. 也可「导出全部 Markdown」（按 `# 标题` 切卡，可再导入），但**不含视图结构**，只适合搬文本。

---

## 7. 可选：Python（仅图标 / 启动图脚本）

`.tmp/make-android-assets.py` 是开发期一次性脚本，不在仓库里；只有要**重新生成 Android 图标和 splash** 时才需要：

```powershell
pip install pillow
python .tmp/make-android-assets.py
```

注意脚本里写死了 `ROOT = Path(r"D:\projects\kcrystal pkm")` 和 Windows 字体（`segoeui.ttf` / `msyh.ttc`），换机器 / 换盘符要先改路径。

---

## 8. 可选加固：把版本钉在新机器上

想要"装上就一定是这个版本"，在 `package.json` 顶层加两行（当前**未加**）：

```json
"packageManager": "pnpm@11.21.0",
"engines": { "node": ">=22.12" }
```

根目录再放一个 `.nvmrc` / `.node-version`（内容 `22`），fnm、nvm-windows、volta 会自动识别。

---

## 9. 已知坑（迁移后最常见）

| 现象 | 原因 / 处理 |
| --- | --- |
| `pnpm install` 报 `ERR_PNPM_OUTDATED_LOCKFILE` | `package.json` 改过但锁文件没更新；确认改动后跑 `pnpm install` 重新锁，或回退改动 |
| `pnpm dev` 报 `Failed to write to output file: node_modules/.vite/...` | 依赖预构建缓存被占用 / 拒写：删 `node_modules/.vite` 重试，或改用 `pnpm build && pnpm preview` |
| `pnpm verify` 起不来 / 浏览器找不到 | 必须先 `pnpm build` 且起静态服务；且本机要装 Edge |
| Android 构建报 JDK 版本 / Kotlin daemon 错误 | 换成 **JDK 21**；Android Studio 自带 JBR 25 已知会失败 |
| Gradle 报 `SDK location not found` | `android/local.properties` 没生成或 `ANDROID_HOME` 没设（见第 5 节） |
| 打开应用看到教程数据 | 正常：首次打开会按"今天"播种 v5 教程工作台（未归类 + 🎓 新手教程 + 🧪 进阶演示） |
| 用 npm / yarn 装完 `dist` 起不来 | 本仓库是 pnpm workspace（`onlyBuiltDependencies: esbuild`），换包管理器会跳过 / 改变构建脚本策略，请统一用 pnpm |
| 跨机器复制了 `node_modules` | 删掉重装；pnpm 的 `node_modules` 是链接结构，跨机器不可移植（本机 store 还在 `D:\\.rust\\pnpm-store\\v11`） |

---

## 10. 验收清单（复制到新机器逐条打勾）

- [ ] `node -v` ≥ 22.12（或 26.x）
- [ ] `pnpm -v` = 11.21.0
- [ ] `pnpm install --frozen-lockfile` 成功
- [ ] `pnpm check` 0 error
- [ ] `pnpm test` 全绿
- [ ] `pnpm build` 产出 `dist/`
- [ ] `pnpm dev` 能打开 `http://127.0.0.1:1430`，首屏有教程卡片
- [ ] （可选）`pnpm verify` 59/59 PASS
- [ ] （可选）JSON 备份已在旧机器导出并带到新机器
- [ ] （可选）`pnpm android:sync` + `gradlew.bat assembleDebug` 出 APK