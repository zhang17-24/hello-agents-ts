# 第三章 大语言模型基础（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第三章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter3/第三章%20大语言模型基础.md)
> 本章代码：`code/`（npx tsx 直接运行，全部为纯算法实现，不需要 API key）

要构建智能体，必须先理解它的「大脑」——大语言模型（LLM）。本章回答四个问题：语言模型如何计算一句话的概率？词如何变成向量？文本如何被切分成 token？Transformer 架构如何工作？

## 3.1 语言模型与 N-gram

**语言模型的核心任务：给一句话打分（概率）。** 用链式法则把句子概率分解为条件概率的连乘：

```
P(w1 w2 w3) = P(w1) × P(w2|w1) × P(w3|w1 w2)
```

N-gram 模型做「马尔可夫假设」：当前词只与前 N-1 个词有关，把历史截断：

```
P(w3|w1 w2) ≈ P(w3|w2)     （bigram，N=2）
```

用统计频率估计条件概率：

```
P(agent|datawhale) = count("datawhale agent") / count("datawhale")
```

`code/n-gram.ts` 完整演示：

```bash
npx tsx chapters/chapter03-llm-basics/code/n-gram.ts
# 第一步: P(datawhale) = 2/6 = 0.333
# 第二步: P(agent|datawhale) = 2/2 = 1.000
# 第三步: P(learns|agent) = 1/2 = 0.500
# 最后: P("datawhale agent learns") ≈ 0.333 * 1.000 * 0.500 = 0.167
```

**N-gram 的局限**：N 太小记不住长距离依赖（「我出生于法国，所以说_」——填「法语」需要回看很远的「法国」）；N 太大则组合爆炸、数据稀疏。现代 LLM 用**神经网络 + 注意力机制**解决了这个问题。

## 3.2 词向量：语义的几何化

把词语映射为稠密向量（embedding），语义关系变成几何运算。最著名的例子：

```
king − man + woman ≈ queen
```

`code/word-embedding.ts` 用纯 TS 数组实现了向量运算与余弦相似度：

```typescript
type Vector = number[];

function dot(a: Vector, b: Vector): number {
  return a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
}

function cosineSimilarity(a: Vector, b: Vector): number {
  return dot(a, b) / (Math.sqrt(dot(a, a)) * Math.sqrt(dot(b, b)));
}
```

```bash
npx tsx chapters/chapter03-llm-basics/code/word-embedding.ts
# king - man + woman 的结果向量: [0.9, 0.2]
# 该结果与 "queen" 的相似度: 1.0000
# 该结果与 "king" 的相似度: 0.8737
```

真实模型的词向量在数百到数千维空间中，同样的几何规律依然成立——这也是第 8 章向量检索（RAG）的基础。

## 3.3 分词：BPE 算法

模型不能直接吃文本，要先**分词（tokenize）**成 token。现代 LLM 的主流方案是 **BPE（Byte Pair Encoding）**：

1. 把所有词拆成字符，每个词末尾加 `</w>` 标记结束；
2. 统计语料中所有**相邻符号对**的频次；
3. 合并最高频的一对（如 `u` + `g` → `ug`）；
4. 重复 N 次，得到子词词表。

它优雅地平衡了「词表大小」与「未知词问题」：罕见词被拆成常见子词（`unbelievable` → `un + believe + able`），新词总能用子词拼出来。

`code/bpe.ts` 完整实现：

```typescript
type Vocab = Map<string, number>;   // 词（空格分隔的符号串）→ 频次

function getStats(vocab: Vocab): Map<string, number> {
  const pairs = new Map<string, number>();
  for (const [word, freq] of vocab) {
    const symbols = word.split(" ");
    for (let i = 0; i < symbols.length - 1; i++) {
      const key = `${symbols[i]},${symbols[i + 1]}`;
      pairs.set(key, (pairs.get(key) ?? 0) + freq);
    }
  }
  return pairs;
}
```

```bash
npx tsx chapters/chapter03-llm-basics/code/bpe.ts
# 第1次合并: u + g -> ug
# 第2次合并: ug + </w> -> ug</w>
# 第3次合并: u + n -> un
# 第4次合并: un + </w> -> un</w>
```

## 3.4 Transformer：一切现代 LLM 的骨架

2017 年《Attention Is All You Need》提出的 Transformer，是 GPT、Qwen、DeepSeek 等一切现代 LLM 的共同骨架。核心组件：

| 组件 | 作用 | 论文章节 |
|------|------|---------|
| 多头注意力 | 让每个 token 动态关注序列中的相关 token | §3.2 |
| 位置前馈网络 | 逐位置的非线性变换 | §3.3 |
| 位置编码 | 注入 token 顺序信息（注意力本身无序） | §3.5 |
| 残差连接 | 让梯度顺利回传，可堆叠深层网络 | §3.1 |

`code/transformer.ts` 用纯 TS 数组实现了完整的编码器-解码器 Transformer（原书用 PyTorch）。核心的缩放点积注意力：

```typescript
/** softmax(QK^T / √d_k) V */
private scaledDotProductAttention(q: Matrix, k: Matrix, v: Matrix, mask?: Matrix): Matrix {
  const scores = scale(matmul(q, transpose(k)), 1 / Math.sqrt(this.dK));
  if (mask) { /* mask=0 的位置置 -1e9，softmax 后趋近 0 */ }
  const probs = softmax(scores);      // 注意力权重
  return matmul(probs, v);            // 加权求和
}
```

```bash
npx tsx chapters/chapter03-llm-basics/code/transformer.ts
# ✓ 前向传播完成，输出形状正确： 4 x 8
```

逐段对照论文公式读这个文件，是理解 Transformer 最快的路径。

## 3.5 与 LLM 对话：调用 Qwen

原书在本地加载 Qwen1.5-0.5B 模型（需要 GPU）。TS 版改用 OpenAI 兼容 API（`code/qwen.ts`）——这也是本书所有 Agent 示例的调用方式：

```typescript
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";

loadEnvFile();
const llm = new LlmClient(configFromEnv());

await llm.chatStream(
  {
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "你好，请介绍你自己。" },
    ],
    maxTokens: 512,
  },
  (delta) => process.stdout.write(delta),   // 打字机流式输出
);
```

```bash
npx tsx chapters/chapter03-llm-basics/code/qwen.ts
```

想本地部署？Ollama 拉取 qwen2.5 后改 `.env`：`OPENAI_BASE_URL=http://localhost:11434/v1`、`OPENAI_MODEL=qwen2.5`。

**三个关键参数**（本书所有示例都会用到）：

| 参数 | 作用 | 经验值 |
|------|------|--------|
| `temperature` | 采样随机性，越高越发散 | 工具调用/推理 0；创作 0.7-1 |
| `maxTokens` | 生成上限，防失控 | 按任务定，默认不限制 |
| `messages` | 对话上下文（system/user/assistant/tool） | 见第 9 章上下文工程 |

## 3.6 本章小结

- 语言模型 = 给文本打分；N-gram 用截断历史近似，长距离依赖是硬伤；
- 词向量把语义变成几何：king − man + woman ≈ queen；
- BPE 用「高频符号对合并」平衡词表大小与未知词问题；
- Transformer = 多头注意力 + 前馈 + 位置编码 + 残差，纯 TS 可完整实现；
- 调用 LLM 用 OpenAI 兼容 API：改 `.env` 即可切换 DeepSeek/Qwen/GLM/OpenAI。

**下一章预告**：第四章将用这套 LLM 调用能力构建三种经典智能体范式——ReAct、Plan-and-Solve、Reflection，让模型从「会说话」进化为「会做事」。
