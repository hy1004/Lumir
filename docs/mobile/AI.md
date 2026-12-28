# AI · 工匠的边界与实现

> AI 是**工匠**，不是助手：人先框选（明确意图），AI 只在框内干活，产出一张**带血统标记**的卡，
> 原文一张不动。v1.2 起，对比表产出就是一张普通**文档卡**——标题 + 表格块，与用户手写的文档同构。
>
> v1.3（schema v4）起多了一条落库规则：**产出卡归入当前主库**——空间库工作区（`navMode === 'library'` 且不是「未归类」）
> 进当前库，其余情况（日志流 / 待归库）进「未归类」。v2.0（v8 UI / schema v5）规则不变。
> 归属可在产出后点卡片头的主库胶囊（轻量 Popover）改；生成卡**不会自动挂到任何视图**，要整理成导图 / 白板 / 看板
> 需要手动挂载（伴随式卡片仓 / 挂载到视图，可跨库软引用）。

## 1. 三条红线

1. **框选即上下文**：请求只包含用户勾选的卡片（`sourceCardIds` 可见），不读全库、不偷偷检索。
2. **血统不可篡改**：AI 卡带 `aiMeta = { prompt, sourceCardIds, model }`；界面必须可展开查看；
   用户手改后只标 `editedByHuman`，**不允许洗白**。
3. **非破坏**：只新增一张卡；不覆盖、不删除、不移动原文。

## 2. 两种执行器

| 模式 | 何时用 | 行为 |
| --- | --- | --- |
| **本地引擎（默认）** | 无网络 / 无 key / 演示 | 确定性规则：从卡片生成对比表或权重评估器；同一输入永远同一结果 |
| **DeepSeek（可选）** | 设置里填了 API Key 且选择 DeepSeek | 直连 `https://api.deepseek.com/chat/completions`，强制 JSON 输出，本地逐字段校验 |

**失败永远回落**：网络错误、CORS 拦截、超时（30s）、配额错误、JSON 不合法、字段越界 →
自动用本地引擎出卡，并在 Toast 里写明原因。AI 入口不会因为网络问题变成死按钮。

两种执行器只是"谁来产出结构"，产出的数据形态完全一致；**本地引擎不是降级占位符**，
它是无 key 场景下唯一保证可用的路径。

## 3. 请求与产出

```ts
// src/ai/types.ts
type CraftOutput = 'table' | 'interactive';

interface CraftsmanRequest {
  prompt: string;
  cards: Card[];        // 勾选的卡片（完整对象；发给模型前压成一行摘要）
  output: CraftOutput;
  settings: AiPrefs;    // { mode: 'local' | 'deepseek', apiKey, model }
}

/** 对比表草稿：写入时由 store 转成「heading + 表格块」的文档卡。 */
interface TableDraft { title: string; columns: string[]; rows: string[][] }

type CraftsmanGeneratedPayload =
  | { cardType: 'note'; payload: TableDraft }
  | { cardType: 'interactive'; payload: InteractivePayload };

type CraftsmanResult = CraftsmanGeneratedPayload & {
  meta: { prompt: string; sourceCardIds: string[]; model: string };  // model: 'local-craftsman' | 'deepseek:xxx'
  warning?: string;   // 例如 "DeepSeek 调用失败（…），已回落到本地引擎"
};
```

`output: 'table'` 时 `cardType` 固定是 `'note'`，载荷是 `TableDraft`——不是卡片，是"造文档卡的原料"。
`output: 'interactive'` 时载荷是完整的 `InteractivePayload`。

框选来自 `view.selectedCards`（store 的 `ui.selectedCardIds` → `selectCards(db, ids)`），
与卡片在哪个主库 / 哪个视图无关：跨库软引用的卡片同样可以被选中，AI 读的仍是同一份内容。

## 4. 产出什么、怎么落卡

### 4.1 对比表 → 一张文档卡

store 收到 `{ cardType: 'note', payload: TableDraft }` 后调用：

```ts
const card = makeNoteCardFromTable({
  title: result.payload.title,
  columns: result.payload.columns,
  rows: result.payload.rows,
  authorType: 'ai_synthesized',
  aiMeta: result.meta,
  libraryId,                 // v5 不变：空间库模式 = 当前库；否则「未归类」
});
```

结果就是一张普通 note 卡：

- `title` 非空 → `heading(2)` 块 + `table` 块；
- `title` 为空 → 只有 `table` 块；
- `text` / `md` 从这两个块派生，搜索、复制 Markdown、AI 再次被框选都按普通文档处理。
- **落库目标**由 `captureTargetLibraryId(db)` 决定（与快记同一条规则）：
  `navMode === 'library'` 且当前库不是「未归类」→ 当前库；否则 → `lib_inbox`（未归类）。
  Toast 会写明「已存入「{库名}」」；归错了可以点卡片头的主库胶囊改，视图挂载不受影响。
- **生成卡不会自动挂视图**：`ops.insertCard` 只负责收进主库；要进导图分支 / 白板 / 看板，
  用卡片 `•••` 菜单里的「挂载到视图」（`MountViewSheet`）或视图内的伴随式卡片仓（跨库软引用）。

本地引擎的规则（确定性）：

| 字段 | 规则 |
| --- | --- |
| 列名 | 指令含「对比 / 比较 / 差异 / 分歧 / 优劣」→ `['对比维度', '核心结论']`；「步骤 / 流程 / 顺序」→ `['步骤', '执行要点']`；「清单 / 待办 / 行动 / 下一步」→ `['事项', '说明']`；否则 `['提炼维度', '核心结论']` |
| 行 | 每张源卡一行：编号 + 卡片标签（≤14 字），第二列是去前缀的卡片摘要（≤30 字） |
| 末行 | `['综合判断', 'N 张卡片（文档 x / 交互 y）· 原文保持不动']` |
| 标题 | `AI 汇总：<指令前 16 字>`，空指令回落「多卡要点提炼」 |

DeepSeek 侧用提示词 + `response_format: { type: 'json_object' }` 约束同一份草稿结构：
`columns` 2–4 列、`rows` 每行长度等于列数、内容必须来自给定卡片、不得编造。
返回后 `parseTablePayload` 再收敛一次（补 `—`、截断过长内容、非法结构抛错）。

### 4.2 交互卡

本地引擎产出 `decision_simulator`：每张源卡一个方案，`scoreA` / `scoreB` 由稳定哈希生成
（同一输入永远同一组分数，不会每次点 AI 分数乱跳），`state.weightA = 60`。

### 4.3 自动绑定到表格块

交互卡生成后，store 在**选中的卡片**里找「含表格块的 note 卡」：

- 恰好一张 → `addBinding(db, 交互卡, 目标卡, 'read_write', 第一张表块 id)`；
- 零张或多张 → 不绑定（宁可不绑，也不猜用户想写进哪张表）；
- 绑定解析统一走 `selectBoundTable(db, interactiveCardId) → { card, block }`，
  `targetBlockId` 存的是目标文档里的具体表格块；`appendRowToBoundTable` 回写时按它定位，
  id 过期 / 缺省则回落到第一张有 id 的表（再不行第一张表）。

所以"算出来的数字变成文档里的数据"这条链路是：**交互卡 → 绑定 → 某个表格块 → 文档卡**，
目标文档仍然是普通的 note 卡，所有引用处实时同步。
v4 下"所有引用处"包括：同一张文档卡被投影到的任意主库视图（跨库软引用）——内容只有一份，
回写一次，所有视图里的表格同步变化。绑定本身不限制两张卡的主库（只看卡片存在与形态）。

## 5. 给模型看什么（`describeCardForPrompt`）

```ts
// src/ai/types.ts（实际实现）
export function describeCardForPrompt(card: Card): string {
  if (card.cardType === 'note') {
    return `[文档] ${oneLine(cardLabel(card), 60)}：${oneLine(card.payload.text, 160)}`;
  }
  return `[交互卡] ${card.payload.title}（${card.payload.widgetType}）`;
}
```

- note 卡只用派生投影 `payload.text`，不把块 JSON / 图片 / 表格结构发给模型；
- `text` 里表格是"单元格以 ` | ` 连接"的纯文本，所以表头与单元格内容能被模型读到；
- 压缩成一行是刻意的：省 token、避免模型把格式当内容；代价是长文档只取开头 160 字，
  真正的大文档梳理不在本轮能力内。

## 6. 安全与隐私

- API Key 只存在本机 `prefs.ai.apiKey`（IndexedDB），**导出备份时会被剔除**；
- 不把卡片内容发往除 DeepSeek 官方接口以外的任何地址；
- 模型输出按"不可信输入"处理：列数 2–4、行 / 项数上限、分数钳制 0–100、名称兜底，越界直接抛错；
- 交互部件在自有 React 组件里渲染（不是 `eval` 模型给的代码）；后续若做"沙盒运行 AI 生成的 HTML"，
  必须 `iframe sandbox` 且不给 `allow-same-origin`。

## 7. 已知限制（诚实清单）

- 浏览器直连 DeepSeek 可能被 **CORS** 拦截（取决于官方接口策略）；被拦时只能回落本地引擎。
  生产环境应经本地代理 / 原生壳转发。
- 本地引擎是**规则生成**，不理解语义：它保证结构正确、可继续手工编辑，不保证"提炼得多聪明"。
- 对比表是**静态文档卡**，不是活体部件：它能像普通表格块一样改格 / 加行，
  但不会随源卡变化自动更新。要"跟着数据变"的形态，只有交互卡 + 绑定回写。
- 自动绑定只在"选中的卡片里恰好一张含表格块的 note 卡"时发生；多张候选时不替用户猜。
- **生成卡不自动进视图**：v4 里视图是显式整理动作，AI 只负责产卡 + 归库；
  想让它出现在导图 / 白板 / 看板里，需要手动挂载（挂到别的库的视图 = 跨库软引用，内容不复制）。
- **落库目标跟随当前导航**：在日志流 / 待归库里生成 → 进未归类；
  在空间库视图里生成 → 进该主库。生成后再改归属走卡片头的主库 Popover，不会自动重挂视图。
- 目前是单轮：不出图、不流式、不做多轮追问、不做自动整理（那是"无人值守"，明确不做）。
- `tests/ai.test.ts` 的用例随产出形态变化需要同步更新；在用例更新完之前，
  不要用旧测试通过与否判断 AI 是否正常。

## 8. 后续

1. 流式生成（先出骨架再落卡）；
2. 让 AI 能"建议"（`suggest_assembly`：建议补哪几张卡 / 压成紧凑态），但**人点才生效**；
3. 沙盒化 AI 生成的 HTML 交互卡（iframe + 受控桥 + 绑定权限）；
4. 生成结果的一轮可撤销（整个 AI 回合回滚）。