import { richTextFromBlocks, richTextFromMarkdown } from '../domain/richdoc';

/** 双端内置欢迎卡共享固定 ID，初次同步时其内容和块 ID 也必须相同。 */
export function welcomePayload() {
  const tutorialMarkdown = [
    '# 新手教程：快速上手 Lumir',
    '',
    '手机上点右下角的 ＋ 记下第一条想法。电脑上可直接在起始页输入。断网也能写，默认保存在本机。',
    '',
    '## 1. 快速记录',
    '',
    '- 电脑上按 `Ctrl/⌘ + N` 呼出随手记，或在起始页直接输入想法，按 `Ctrl/⌘ + Enter` 即可保存',
    '- 想写得更长时，手机上点 **放大写**，电脑上点 **展开写长文**',
    '',
    '## 2. 富文本写作与排版',
    '',
    '- 在正文输入 `# `、`## `、`### ` 创建多级标题，输入 `/` 唤出块命令菜单，输入 `[[` 建立双链引用',
    '- 支持 Markdown 表格、代码块、待办清单、LaTeX 数学公式（`$...$` / `$$...$$`）与 `#标签`',
    '- 打开 **偏好设置 → 通用与外观 → 标题样式**，可一键开启标题居中、调节标题字号与彩色标题',
    '',
    '## 3. 多维整理与空间视图',
    '',
    '- 手机上点底部的 **视图**，电脑上打开左侧栏。可以在主库内创建 **白板**、**思维导图**、**看板** 与 **PDF 批注** 视图',
    '- 同一张卡片可挂载到多个视图中复用，修改一处全局同步',
    '',
    '## 4. 搜索、AI 助手与备份',
    '',
    '- 手机上点右上角的放大镜搜索。电脑上按 `Ctrl/⌘ + K` 搜索，按 `Ctrl/⌘ + J` 唤起 **Lumir AI** 伴随对话',
    '- 在设置中导出 `.lumir` 完整归档，或配置跨设备同步',
  ].join('\n');

  const { doc } = richTextFromMarkdown(tutorialMarkdown);
  return richTextFromBlocks(doc.blocks.map((block, i) => ({ ...block, id: `blk_starter_welcome_${i}` })));
}
