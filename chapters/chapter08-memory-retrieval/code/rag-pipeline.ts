/**
 * 第 8 章：RAG 完整管线（对应原书 10_RAG_Pipeline_Complete.py 与 rag/pipeline.py）
 *
 * 管线五步：文档加载 → Markdown 标题感知切分 → 向量化 → 余弦检索 → LLM 增强生成。
 *
 * 纯函数（切分/提示词构建/结果合并）与检索部分无需 API key，可本地实跑；
 * ask() 完整问答与 MQE/HyDE 查询扩展需要 LLM（.env 配置）。
 *
 * 与原书的差异：
 *   - MarkItDown 多格式解析 → TS 版只处理文本/Markdown（README 有说明）；
 *   - Qdrant 向量库 → VectorIndex 内存暴力检索（语义一致）；
 *   - 嵌入模型 → LocalHashEmbedder（本地演示）或 OpenAI 兼容 /embeddings（生产）。
 *
 * 运行（无需 API key 的本地部分 + 可选的远端问答）：
 *   npx tsx chapters/chapter08-memory-retrieval/code/rag-pipeline.ts
 */
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import type { ChatMessage } from "../../../src/index.js";
import { approxTokenLen } from "./text-utils.js";
import { LocalHashEmbedder, RemoteEmbedder, VectorIndex } from "./vector-search.js";
import type { TextEmbedder, VectorHit } from "./vector-search.js";

/** 一个语义段落（标题感知切分的产物） */
export interface Paragraph {
  content: string;
  /** 所属标题路径，如 "人工智能发展史 > 第二阶段" */
  headingPath: string | null;
  /** 在原文中的字符起止位置 */
  start: number;
  end: number;
}

/** 一个分块（多个段落按 Token 预算合并 + 重叠） */
export interface Chunk {
  content: string;
  start: number;
  end: number;
  headingPath: string | null;
}

/**
 * 按 Markdown 标题层次切分段落（对应原书 _split_paragraphs_with_headings）：
 * 以 # / ## / ### 标题行与空行为边界，保持语义完整性，
 * 并维护「标题路径」供检索结果溯源。
 */
export function splitMarkdownByHeadings(text: string): Paragraph[] {
  const lines = text.split(/\r?\n/);
  let headingStack: string[] = [];
  const paragraphs: Paragraph[] = [];
  let buf: string[] = [];
  let charPos = 0;

  const flushBuf = (endPos: number): void => {
    if (buf.length === 0) return;
    const content = buf.join("\n").trim();
    if (content === "") return;
    paragraphs.push({
      content,
      headingPath: headingStack.length > 0 ? headingStack.join(" > ") : null,
      start: Math.max(0, endPos - content.length),
      end: endPos,
    });
  };

  for (const raw of lines) {
    if (raw.trimStart().startsWith("#")) {
      flushBuf(charPos);
      // 统计前导 # 的数量作为标题层级（对应原书 len(raw) - len(raw.lstrip('#'))）
      let level = 0;
      while (level < raw.length && raw[level] === "#") {
        level += 1;
      }
      if (level <= 0) level = 1;
      const title = raw.replace(/^#+\s*/, "").trim();
      if (level <= headingStack.length) {
        headingStack = headingStack.slice(0, level - 1);
      }
      headingStack.push(title);
      charPos += raw.length + 1;
      continue;
    }
    if (raw.trim() === "") {
      flushBuf(charPos);
      buf = [];
    } else {
      buf.push(raw);
    }
    charPos += raw.length + 1;
  }
  flushBuf(charPos);

  // 兜底：完全没有标题/空行结构的文本整段作为一个段落
  if (paragraphs.length === 0) {
    paragraphs.push({ content: text, headingPath: null, start: 0, end: text.length });
  }
  return paragraphs;
}

/**
 * 基于 Token 数量把段落合并成分块（对应原书 _chunk_paragraphs）：
 *   - 每块不超过 chunkTokens（单个超长段落单独成块）；
 *   - 相邻块之间保留 overlapTokens 的重叠，保持上下文连续性。
 */
export function chunkParagraphs(
  paragraphs: Paragraph[],
  chunkTokens: number,
  overlapTokens: number,
): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: Paragraph[] = [];
  let curTokens = 0;
  let i = 0;

  const makeChunk = (): Chunk => {
    const content = cur.map((p) => p.content).join("\n\n");
    const start = cur[0]?.start ?? 0;
    const end = cur[cur.length - 1]?.end ?? start;
    const headingPath =
      [...cur].reverse().find((p) => p.headingPath !== null)?.headingPath ?? null;
    return { content, start, end, headingPath };
  };

  while (i < paragraphs.length) {
    const p = paragraphs[i]!;
    const pTokens = Math.max(1, approxTokenLen(p.content));

    if (curTokens + pTokens <= chunkTokens || cur.length === 0) {
      cur.push(p);
      curTokens += pTokens;
      i += 1;
    } else {
      chunks.push(makeChunk());

      // 重叠：从当前块末尾回取段落，直到达到 overlapTokens 预算
      if (overlapTokens > 0 && cur.length > 0) {
        const kept: Paragraph[] = [];
        let keptTokens = 0;
        for (let k = cur.length - 1; k >= 0; k--) {
          const t = Math.max(1, approxTokenLen(cur[k]!.content));
          if (keptTokens + t > overlapTokens) break;
          kept.push(cur[k]!);
          keptTokens += t;
        }
        cur = kept.reverse();
        curTokens = keptTokens;
      } else {
        cur = [];
        curTokens = 0;
      }
    }
  }
  if (cur.length > 0) {
    chunks.push(makeChunk());
  }
  return chunks;
}

/** 构建增强生成提示词：资料注入 + 只依据资料作答的约束（对应原书上下文构建） */
export function buildPrompt(question: string, context: string): ChatMessage[] {
  return [
    {
      role: "system",
      content:
        "你是严谨的文档问答助手。只依据给定的参考资料回答；资料中没有的信息要明确说不知道，不要编造。回答使用中文，简洁准确。",
    },
    {
      role: "user",
      content: `参考资料：\n${context}\n\n问题：${question}`,
    },
  ];
}

export interface RagPipelineOptions {
  /** 嵌入器：本地哈希（演示）或远端 API（生产） */
  embedder: TextEmbedder;
  /** LLM 客户端：ask() 生成答案时需要（不传则只能 search） */
  llm?: LlmClient;
  /** 分块 Token 预算，默认 300 */
  chunkTokens?: number;
  /** 块间重叠 Token 数，默认 60 */
  overlapTokens?: number;
}

/**
 * RAG 管线：addDocument（切分→向量化→索引）→ search（检索）→ ask（增强生成）。
 * 对应原书 create_rag_pipeline 的五层七步设计。
 */
export class RagPipeline {
  private readonly index: VectorIndex;
  private readonly llm?: LlmClient;
  private readonly chunkTokens: number;
  private readonly overlapTokens: number;
  private docCount = 0;
  private chunkCount = 0;

  constructor(options: RagPipelineOptions) {
    this.index = new VectorIndex(options.embedder);
    this.llm = options.llm;
    this.chunkTokens = options.chunkTokens ?? 300;
    this.overlapTokens = options.overlapTokens ?? 60;
  }

  /** 文档加载：Markdown 标题感知切分 → Token 分块 → 逐块向量化入索引，返回分块数 */
  async addDocument(
    text: string,
    documentId: string,
    metadata?: Record<string, string | number>,
  ): Promise<number> {
    const paragraphs = splitMarkdownByHeadings(text);
    const chunks = chunkParagraphs(paragraphs, this.chunkTokens, this.overlapTokens);
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      await this.index.add(`${documentId}#${i}`, c.content, {
        documentId,
        chunkIndex: i,
        headingPath: c.headingPath ?? "",
        start: c.start,
        end: c.end,
        ...metadata,
      });
    }
    this.docCount += 1;
    this.chunkCount += chunks.length;
    return chunks.length;
  }

  /** 检索：返回 topK 个最相关的分块（含分数与溯源元数据） */
  async search(query: string, topK = 4): Promise<VectorHit[]> {
    return this.index.search(query, topK);
  }

  /** 增强生成：检索 → 注入提示词 → LLM 生成答案（需要 llm 选项与 API key） */
  async ask(question: string, topK = 4): Promise<{ answer: string; sources: VectorHit[] }> {
    if (!this.llm) {
      throw new Error("ask() 需要 LlmClient：请先配置 .env，再以 { llm } 选项创建 RagPipeline");
    }
    const hits = await this.search(question, topK);
    const context = hits
      .map((h, i) => `[资料 ${i + 1}]（来源：${h.id}）\n${h.text}`)
      .join("\n\n");
    const res = await this.llm.chat({
      messages: buildPrompt(question, context),
      temperature: 0.2,
    });
    return { answer: res.choices[0]?.message.content ?? "", sources: hits };
  }

  stats(): { documents: number; chunks: number } {
    return { documents: this.docCount, chunks: this.chunkCount };
  }
}

/** MQE：多查询扩展（需要 LLM）——生成语义等价/互补的多样化查询，提升召回 */
export async function expandQueriesWithLlm(
  llm: LlmClient,
  query: string,
  n = 2,
): Promise<string[]> {
  try {
    const res = await llm.chat({
      messages: [
        {
          role: "system",
          content: "你是检索查询扩展助手。生成语义等价或互补的多样化查询。使用中文，简短，避免标点。",
        },
        { role: "user", content: `原始查询：${query}\n请给出 ${n} 个不同表述的查询，每行一个。` },
      ],
      temperature: 0.3,
    });
    const lines = (res.choices[0]?.message.content ?? "")
      .split("\n")
      .map((l) => l.replace(/^[-*\d.\s]+/, "").trim())
      .filter((l) => l.length > 0);
    return lines.length > 0 ? lines.slice(0, n) : [query];
  } catch {
    return [query]; // 失败时退回原始查询
  }
}

/** HyDE：假设文档嵌入（需要 LLM）——先让 LLM 写一段假设答案，用答案去检索 */
export async function generateHypotheticalDocWithLlm(
  llm: LlmClient,
  query: string,
): Promise<string | null> {
  try {
    const res = await llm.chat({
      messages: [
        {
          role: "system",
          content: "根据用户问题，先写一段可能的答案性段落，用于向量检索的查询文档（不要分析过程）。",
        },
        { role: "user", content: `问题：${query}\n请直接写一段中等长度、客观、包含关键术语的段落。` },
      ],
      temperature: 0.3,
    });
    return res.choices[0]?.message.content ?? null;
  } catch {
    return null;
  }
}

/**
 * 扩展检索框架（对应原书 search_vectors_expanded 的合并逻辑，纯函数）：
 * 对多个扩展查询分别检索 → 按 id 去重（保留最高分）→ 合并排序取 topK。
 * 查询扩展的生成需要 LLM，但「扩展-检索-合并」本身不需要。
 */
export async function mergeExpandedSearch(
  searchFn: (query: string, limit: number) => Promise<VectorHit[]>,
  expansions: string[],
  topK: number,
  candidatePoolMultiplier = 4,
): Promise<VectorHit[]> {
  const pool = Math.max(topK * candidatePoolMultiplier, 20);
  const per = Math.max(1, Math.floor(pool / Math.max(1, expansions.length)));
  const agg = new Map<string, VectorHit>();
  for (const q of expansions) {
    if (!q) continue;
    const hits = await searchFn(q, per);
    for (const h of hits) {
      const prev = agg.get(h.id);
      if (!prev || h.score > prev.score) {
        agg.set(h.id, h);
      }
    }
  }
  return [...agg.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(0, topK));
}

/** 演示知识库：一篇带标题层次的长文档（节选自原书示例） */
const DEMO_DOC = `# 人工智能发展史

## 引言
人工智能（Artificial Intelligence, AI）的发展历程可以追溯到20世纪50年代。从最初的符号主义方法到现代的深度学习，AI经历了多次重要的发展阶段。

## 第一阶段：符号主义时代（1950s-1980s）
### 起源与发展
1950年，阿兰·图灵发表了著名的论文《计算机器与智能》，提出了"图灵测试"的概念。这标志着人工智能研究的正式开始。

### 主要成就
- 1956年达特茅斯会议，正式提出"人工智能"概念
- 专家系统的发展，如MYCIN医疗诊断系统
- 逻辑推理和知识表示方法的建立

### 局限性
符号主义方法虽然在某些领域取得了成功，但面临着知识获取瓶颈和常识推理困难等问题。

## 第二阶段：连接主义复兴（1980s-2000s）
### 神经网络的回归
1986年，Rumelhart等人重新发现了反向传播算法，使得多层神经网络的训练成为可能。

### 重要突破
- 多层感知机的成功应用
- 卷积神经网络在图像识别中的应用
- 循环神经网络处理序列数据

## 第三阶段：深度学习革命（2000s-至今）
### 深度学习的兴起
2006年，Geoffrey Hinton等人提出了深度信念网络，开启了深度学习的新时代。

### 关键技术突破
- GPU并行计算的应用
- 大数据的可获得性
- 改进的训练算法和正则化技术

### 重大成就
- 2012年AlexNet在ImageNet竞赛中的突破性表现
- 2016年AlphaGo击败世界围棋冠军
- 2017年Transformer架构的提出
- 2020年GPT-3等大语言模型的出现

## 第四阶段：通用人工智能探索（2020s-未来）
### 当前趋势
- 多模态AI的发展
- 自监督学习方法的普及

### 未来展望
人工智能正朝着更加通用、可解释和安全的方向发展。通用人工智能（AGI）的实现仍然是一个长期目标。

## 结论
人工智能的发展是一个螺旋上升的过程，每个阶段都有其独特的贡献和局限性。

## 参考文献
1. Turing, A. M. (1950). Computing machinery and intelligence.
2. Goodfellow, I., Bengio, Y., & Courville, A. (2016). Deep Learning.
`;

function printHit(hit: VectorHit, index: number): void {
  const src = hit.metadata?.headingPath ? `（章节：${hit.metadata.headingPath}）` : "";
  console.log(`     ${index}. [${hit.score.toFixed(4)}] ${hit.id} ${src}`);
  console.log(`        ${hit.text.slice(0, 60).replace(/\n/g, " ")}...`);
}

/** 本地演示（无需 API key）：切分 + 本地哈希嵌入检索 + 扩展检索合并 */
async function runLocalDemo(): Promise<void> {
  console.log("\n--- 本地管线演示（无需 API key）---");

  const pipeline = new RagPipeline({
    embedder: new LocalHashEmbedder(256),
    chunkTokens: 120,
    overlapTokens: 30,
  });

  console.log(`\n1. 文档加载与切分（chunkTokens=120, overlapTokens=30）`);
  const paragraphs = splitMarkdownByHeadings(DEMO_DOC);
  console.log(`   标题感知切分 → ${paragraphs.length} 个段落，前 3 个：`);
  for (const p of paragraphs.slice(0, 3)) {
    console.log(`     [${p.headingPath ?? "(无标题)"}] ${p.content.slice(0, 30)}...`);
  }
  const chunkCount = await pipeline.addDocument(DEMO_DOC, "ai_history", { type: "demo" });
  console.log(`   分块完成 → ${chunkCount} 个块（块间重叠 ${30} tokens 保持上下文连续）`);
  console.log(`   ${JSON.stringify(pipeline.stats())}`);

  console.log("\n2. 基础向量检索（本地哈希嵌入）");
  for (const q of ["图灵测试是什么", "反向传播算法", "Transformer架构是谁提出的"]) {
    console.log(`   查询: "${q}"`);
    const hits = await pipeline.search(q, 2);
    for (let i = 0; i < hits.length; i++) {
      printHit(hits[i]!, i + 1);
    }
  }

  console.log("\n3. 扩展检索（手写扩展查询，演示「扩展-检索-合并」核心逻辑）");
  const expansions = [
    "深度学习的关键技术突破",
    "GPU并行计算和大数据的作用",
    "深度学习时代有哪些重大成就",
  ];
  const merged = await mergeExpandedSearch(
    (q, n) => pipeline.search(q, n),
    expansions,
    3,
  );
  console.log(`   ${expansions.length} 个查询合并去重后 top3：`);
  for (let i = 0; i < merged.length; i++) {
    printHit(merged[i]!, i + 1);
  }
}

/** 远端演示（需要 API key）：真实嵌入 + MQE/HyDE + LLM 增强生成 */
async function runRemoteDemo(): Promise<void> {
  console.log("\n--- 远端完整问答演示（需要 .env）---");
  try {
    loadEnvFile();
    const cfg = configFromEnv();
    const llm = new LlmClient(cfg);
    const embedModel = process.env.EMBED_MODEL ?? "text-embedding-3-small";
    const embedder = new RemoteEmbedder({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: embedModel,
    });

    const pipeline = new RagPipeline({ embedder, llm, chunkTokens: 300, overlapTokens: 60 });
    const chunks = await pipeline.addDocument(DEMO_DOC, "ai_history");
    console.log(`   已索引 ${chunks} 个分块（嵌入模型：${embedModel}）`);

    const question = "反向传播算法是什么时候被重新发现的？";
    console.log(`\n   问题: ${question}`);

    // MQE 多查询扩展
    const expansions = await expandQueriesWithLlm(llm, question, 2);
    console.log(`   MQE 扩展查询: ${expansions.join(" / ")}`);

    // HyDE 假设文档
    const hyde = await generateHypotheticalDocWithLlm(llm, question);
    console.log(`   HyDE 假设文档: ${hyde ? hyde.slice(0, 60) + "..." : "(生成失败)"}`);

    const queries = [...expansions, ...(hyde ? [hyde] : [])];
    const merged = await mergeExpandedSearch((q, n) => pipeline.search(q, n), queries, 4);
    console.log(`   合并检索命中 ${merged.length} 个分块`);

    const { answer, sources } = await pipeline.ask(question, 4);
    console.log(`\n   回答: ${answer}`);
    console.log(`   参考来源: ${sources.map((s) => s.id).join("、")}`);
  } catch (err) {
    console.log("   ⚠️ 未配置 API key 或调用失败，跳过远端演示。");
    console.log("   请在项目根目录 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL（可选 EMBED_MODEL）后重试。");
    console.log(`   错误信息：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  console.log("📚 RAG 完整管线演示（切分 → 嵌入 → 检索 → 增强生成）");
  console.log("=".repeat(60));
  await runLocalDemo();
  await runRemoteDemo();
  console.log("\n✅ RAG 管线演示完成");
}

// 直接运行时执行演示
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
