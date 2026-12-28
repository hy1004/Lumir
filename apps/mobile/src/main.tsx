import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/app.css';
import { App } from './app/App';

/**
 * 原生壳里状态栏 / 导航栏用浅色背景 + 深色图标，和纸面底一致；
 * Web 版没有原生 SystemBars，插件 Web 实现是 no-op，抛错也直接忽略。
 */
if (Capacitor.isNativePlatform()) {
  void SystemBars.setStyle({ style: SystemBarsStyle.Light }).catch(() => {
    /* 老系统 / 非 Android 平台不支持时静默降级 */
  });
  document.documentElement.dataset.native = 'true';
}

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);