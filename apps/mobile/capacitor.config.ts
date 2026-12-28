import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor 壳配置（Android 优先）：
 * - 前端构建产物仍是 `dist/`，Capacitor 把整份静态资源打进 APK，用本地 https scheme 加载；
 * - 数据（IndexedDB）与 Web 版同源，仍在设备本地；
 * - 状态栏 / 导航栏交给 Capacitor 8 的 SystemBars（见 src/main.tsx），
 *   安全区由 Capacitor 注入的 `--safe-area-inset-*` + CSS 的 env() 双保险处理。
 */
const config: CapacitorConfig = {
  appId: 'com.lumir.mobile',
  appName: 'Lumir',
  webDir: 'dist',
  backgroundColor: '#FAF9F6',
  android: {
    backgroundColor: '#FAF9F6',
    // 本地优先应用不加载任何远程内容，混合内容保持关闭。
    allowMixedContent: false,
    // 生产构建不默认开 WebView 调试；需要排查时用 `npx cap run android -l --external` 或临时改 true。
    webContentsDebuggingEnabled: false,
    loggingBehavior: 'debug',
  },
  plugins: {
    // Capacitor 8 内置 SystemBars：纸面底 + 深色状态栏图标；
    // insetsHandling 设为 disable，交由 MainActivity 原生 WindowInsetsCompat 监听器统一处理安全区，
    // 避免 Android 15+/16 Edge-to-Edge + WebView>=140 时 JS 注入 --safe-area-inset-top 滞后或为 0px 导致顶部被状态栏遮挡。
    SystemBars: {
      style: 'LIGHT',
      insetsHandling: 'disable',
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;