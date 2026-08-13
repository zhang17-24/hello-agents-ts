/**
 * 第 9 章：ContextBuilder —— GSSC 上下文构建器（对应原书 hello_agents/context/builder.py）
 *
 * 核心思想：把"获取(Gather)-选择(Select)-结构化(Structure)-压缩(Compress)"
 * 抽象成一条可复用流水线，每次调用 LLM 前，把分散的信息源
 * （系统提示词、用户查询、工具描述、历史消息、记忆、证据）
 * 组装成结构化、高信号密度的消息列表。
 *
 * 设计要点（与原书一致）：
 * - ContextPacket：统一的信息单元（内容 + 时间戳 + token 数 + 相关性分 + 元数据）；
 * - ContextConfig：预算与权重配置，reserve_ratio 为系统指令预留空间；
 * - 评分机制：综合分数 = relevance_weight × 相关性 + recency_weight × 新近性，
 *   相关性用 Jaccard 词重叠，新近性用指数衰减；按分数贪心填充 token 预算；
 * - 结构模板：[Role & Policies] / [Task] / [Tools] / [Evidence] / [Context] / [Output]；
 * - Compress 兜底：超预算时按分区整体保留/截断，保持结构完整。
 *
 * 与原书的差异：原书可选挂载 MemoryTool / RAGTool（Python 框架组件），
 * TS 版把它们抽象为普通输入（memories / evidence 数组），由调用方喂入——
 * 本章 9.4 节的 NoteTool 检索结果就通过 customPackets 传入。
 *
 * 纯逻辑、零依赖、无需 API key。运行：
 *   npx tsx chapters/chapter09-context-engineering/code/context-builder.ts
 */
import type { ChatMessage } from "../../../src/index.js";

/** 候选信息包：上下文流水线中信息的基本单元 */
export interface ContextPacket {
  /** 信息内容 */
  content: string;
  /** 时间戳（用于新近性评分） */
  timestamp: Date;
  /** Token 数量（估算） */
  tokenCount: number;
  /** 相关性分数 0.0-1.0；0.5 表示默认值，Select 阶段会按 Jaccard 重新计算 */
  relevanceScore: number;
  /** 元数据：type 决定 Structure 阶段的分区归属 */
  metadata: Record<string, string>;
}

/** 上下文构建配置（对应原书 ContextConfig） */
export interface ContextConfig {
  /** 最大 token 预算 */
  maxTokens: number;
  /** 为系统指令等固定信息预留的比例 (0.0-1.0) */
  reserveRatio: number;
  /** 最低相关性阈值，低于此值的信息包被过滤 */
  minRelevance: number;
  /** 是否启用 Compress 兜底压缩 */
  enableCompression: boolean;
  /** 新近性权重（与 relevanceWeight 之和必须为 1） */
  recencyWeight: number;
  /** 相关性权重 */
  relevanceWeight: number;
}

/** 默认配置（与原书一致） */
export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  maxTokens: 3000,
  reserveRatio: 0.2,
  minRelevance: 0.1,
  enableCompression: true,
  recencyWeight: 0.3,
  relevanceWeight: 0.7,
};

/** 构建输入：所有信息源都在这里汇集 */
export interface BuildInput {
  /** 用户查询（必填，进入 [Task] 分区） */
  userQuery: string;
  /** 系统指令（进入 [Role & Policies] 分区，始终保留） */
  systemInstructions?: string;
  /** 对话历史（仅保留最近 5 条） */
  conversationHistory?: ChatMessage[];
  /** 长期记忆条目（进入 [Context] 分区） */
  memories?: Array<{ content: string; timestamp?: Date; importance?: number }>;
  /** 外部检索证据（进入 [Evidence] 分区） */
  evidence?: string[];
  /** 工具描述（进入 [Tools] 分区，始终保留） */
  toolDescriptions?: string[];
  /** 自定义信息包（NoteTool 检索结果、TerminalTool 输出等） */
  customPackets?: ContextPacket[];
}

/** 构建结果 */
export interface BuildResult {
  /** 结构化的上下文字符串（可直接作为 system 消息） */
  text: string;
  /** 组装好的消息列表，可直接发给 LlmClient.chat() */
  messages: ChatMessage[];
  /** 统计信息：便于调试与 A/B 测试 */
  stats: {
    /** Gather 阶段汇集的信息包数 */
    gathered: number;
    /** Select 阶段选中的信息包数 */
    selected: number;
    /** 选中信息包占用的 token 数 */
    tokensUsed: number;
    /** 是否触发了 Compress 压缩 */
    compressed: boolean;
  };
}

/** 估算文本 token 数：中文 1 字符 ≈ 1 token，英文 1 单词 ≈ 1.3 tokens（与原书一致） */
export function estimateTokens(text: string): number {
  const chineseChars = (text.match(/[一-鿿]/g) ?? []).length;
  const englishWords = text.split(/\s+/).filter((w) => w.length > 0).length;
  return Math.floor(chineseChars + englishWords * 1.3);
}

/** Jaccard 词重叠相关性（0.0-1.0）。生产环境可替换为向量相似度 */
export function jaccardRelevance(content: string, query: string): number {
  const contentWords = new Set(content.toLowerCase().split(/\s+/).filter(Boolean));
  const queryWords = new Set(query.toLowerCase().split(/\s+/).filter(Boolean));
  if (queryWords.size === 0) return 0.0;
  let intersection = 0;
  for (const w of queryWords) if (contentWords.has(w)) intersection++;
  const union = new Set([...contentWords, ...queryWords]).size;
  return union === 0 ? 0 : intersection / union;
}

/**
 * 新近性评分：指数衰减模型，24 小时内保持高分，之后逐渐衰减（与原书一致）。
 * 返回值钳制在 [0.1, 1.0]。
 */
export function recencyScore(timestamp: Date, now: Date = new Date()): number {
  const ageHours = (now.getTime() - timestamp.getTime()) / 3_600_000;
  const decayFactor = 0.1;
  const score = Math.exp((-decayFactor * ageHours) / 24);
  return Math.max(0.1, Math.min(1.0, score));
}

/** 校验并合并配置 */
function normalizeConfig(partial?: Partial<ContextConfig>): ContextConfig {
  const config: ContextConfig = { ...DEFAULT_CONTEXT_CONFIG, ...partial };
  if (config.reserveRatio < 0 || config.reserveRatio > 1) {
    throw new Error("reserveRatio 必须在 [0, 1] 范围内");
  }
  if (config.minRelevance < 0 || config.minRelevance > 1) {
    throw new Error("minRelevance 必须在 [0, 1] 范围内");
  }
  if (Math.abs(config.recencyWeight + config.relevanceWeight - 1.0) > 1e-6) {
    throw new Error("recencyWeight + relevanceWeight 必须等于 1.0");
  }
  return config;
}

/**
 * ContextBuilder：GSSC 上下文构建器。
 * 使用：new ContextBuilder(config).build({ userQuery, ... }) → { text, messages }
 */
export class ContextBuilder {
  private readonly config: ContextConfig;

  constructor(config?: Partial<ContextConfig>) {
    this.config = normalizeConfig(config);
  }

  /** 对外主入口：Gather → Select → Structure → Compress */
  build(input: BuildInput): BuildResult {
    const packets = this.gather(input);
    const selected = this.select(packets, input.userQuery);
    let text = this.structure(selected, input.userQuery);

    let compressed = false;
    if (this.config.enableCompression) {
      const before = estimateTokens(text);
      text = this.compress(text, this.config.maxTokens);
      compressed = estimateTokens(text) < before;
    }

    const messages: ChatMessage[] = [
      { role: "system", content: text },
      { role: "user", content: input.userQuery },
    ];

    return {
      text,
      messages,
      stats: {
        gathered: packets.length,
        selected: selected.length,
        tokensUsed: estimateTokens(text),
        compressed,
      },
    };
  }

  // ── (1) Gather：多源信息汇集 ──────────────────────────────────────
  // 关键设计：每个外部数据源独立容错，单一来源失败不影响整体流程。
  gather(input: BuildInput): ContextPacket[] {
    const packets: ContextPacket[] = [];
    const now = new Date();

    // 1. 系统指令：最高优先级，不参与评分（始终保留）
    if (input.systemInstructions) {
      packets.push({
        content: input.systemInstructions,
        timestamp: now,
        tokenCount: estimateTokens(input.systemInstructions),
        relevanceScore: 1.0,
        metadata: { type: "system_instruction", priority: "high" },
      });
    }

    // 2. 工具描述：进入 [Tools] 分区，同样始终保留
    for (const desc of input.toolDescriptions ?? []) {
      packets.push({
        content: desc,
        timestamp: now,
        tokenCount: estimateTokens(desc),
        relevanceScore: 1.0,
        metadata: { type: "tool_description" },
      });
    }

    // 3. 长期记忆（原书对应 MemoryTool 检索结果）
    for (const mem of input.memories ?? []) {
      packets.push({
        content: mem.content,
        timestamp: mem.timestamp ?? now,
        tokenCount: estimateTokens(mem.content),
        relevanceScore: mem.importance ?? 0.6,
        metadata: { type: "memory" },
      });
    }

    // 4. 外部证据（原书对应 RAGTool 检索结果）
    for (const ev of input.evidence ?? []) {
      packets.push({
        content: ev,
        timestamp: now,
        tokenCount: estimateTokens(ev),
        relevanceScore: 0.7,
        metadata: { type: "evidence" },
      });
    }

    // 5. 对话历史：只保留最近 5 条，避免上下文窗口被历史占据
    const recentHistory = (input.conversationHistory ?? []).slice(-5);
    for (const msg of recentHistory) {
      packets.push({
        content: `${msg.role}: ${msg.content}`,
        timestamp: now,
        tokenCount: estimateTokens(msg.content),
        relevanceScore: 0.6, // 历史消息的基础相关性
        metadata: { type: "conversation_history", role: msg.role },
      });
    }

    // 6. 自定义信息包（如 NoteTool 检索出的笔记）
    packets.push(...(input.customPackets ?? []));

    console.log(`[ContextBuilder] 汇集了 ${packets.length} 个候选信息包`);
    return packets;
  }

  // ── (2) Select：智能信息选择 ──────────────────────────────────────
  // 综合分数 = relevance_weight × 相关性 + recency_weight × 新近性；
  // 过滤低相关性信息；按分数降序贪心填充 token 预算。
  select(packets: ContextPacket[], userQuery: string): ContextPacket[] {
    const fixed = packets.filter((p) =>
      ["system_instruction", "tool_description"].includes(p.metadata.type ?? ""),
    );
    const candidates = packets.filter(
      (p) => !["system_instruction", "tool_description"].includes(p.metadata.type ?? ""),
    );

    const fixedTokens = fixed.reduce((sum, p) => sum + p.tokenCount, 0);
    const availableTokens = Math.floor(this.config.maxTokens * (1 - this.config.reserveRatio));
    const remainingTokens = availableTokens - fixedTokens;

    if (remainingTokens <= 0) {
      console.log("[WARNING] 固定信息已占满所有 token 预算");
      return fixed;
    }

    const scored: Array<{ score: number; packet: ContextPacket }> = [];
    const now = new Date();
    for (const packet of candidates) {
      // 默认值 0.5 表示尚未计算，需要按 Jaccard 重新计算
      let relevance = packet.relevanceScore;
      if (relevance === 0.5) {
        relevance = jaccardRelevance(packet.content, userQuery);
        packet.relevanceScore = relevance;
      }
      const recency = recencyScore(packet.timestamp, now);
      const combined =
        this.config.relevanceWeight * relevance + this.config.recencyWeight * recency;

      if (relevance >= this.config.minRelevance) {
        scored.push({ score: combined, packet });
      }
    }

    scored.sort((a, b) => b.score - a.score);

    // 贪心选择：按分数从高到低填充，直到 token 预算耗尽
    const selected = [...fixed];
    let currentTokens = fixedTokens;
    for (const { packet } of scored) {
      if (currentTokens + packet.tokenCount <= availableTokens) {
        selected.push(packet);
        currentTokens += packet.tokenCount;
      }
    }

    console.log(`[ContextBuilder] 选择了 ${selected.length} 个信息包，共 ${currentTokens} tokens`);
    return selected;
  }

  // ── (3) Structure：结构化输出 ─────────────────────────────────────
  // 按 metadata.type 把信息包归入固定分区。清晰的分区让人类和模型
  // 都更容易理解上下文结构，也便于调试与扩展。
  structure(selected: ContextPacket[], userQuery: string): string {
    const roleAndPolicies: string[] = [];
    const tools: string[] = [];
    const evidence: string[] = [];
    const context: string[] = [];

    for (const packet of selected) {
      const type = packet.metadata.type ?? "general";
      if (type === "system_instruction") roleAndPolicies.push(packet.content);
      else if (type === "tool_description") tools.push(packet.content);
      else if (type === "evidence" || type === "rag_result" || type === "knowledge")
        evidence.push(packet.content);
      else context.push(packet.content);
    }

    const sections: string[] = [];
    if (roleAndPolicies.length > 0) {
      sections.push(`[Role & Policies]\n${roleAndPolicies.join("\n")}`);
    }
    sections.push(`[Task]\n${userQuery}`);
    if (tools.length > 0) {
      sections.push(`[Tools]\n${tools.join("\n")}`);
    }
    if (evidence.length > 0) {
      sections.push(`[Evidence]\n${evidence.join("\n---\n")}`);
    }
    if (context.length > 0) {
      sections.push(`[Context]\n${context.join("\n")}`);
    }
    sections.push("[Output]\n请基于以上信息，提供准确、有据的回答。");

    return sections.join("\n\n");
  }

  // ── (4) Compress：兜底压缩 ────────────────────────────────────────
  // 分区压缩保持结构完整性：能整体保留的分区保留，放不下的分区
  // 截断并打上标记。生产环境可将截断替换为 LLM 摘要。
  compress(context: string, maxTokens: number): string {
    const currentTokens = estimateTokens(context);
    if (currentTokens <= maxTokens) return context;

    console.log(`[ContextBuilder] 上下文超限（${currentTokens} > ${maxTokens}），执行压缩`);

    const sections = context.split("\n\n");
    const kept: string[] = [];
    let currentTotal = 0;

    for (const section of sections) {
      const sectionTokens = estimateTokens(section);
      if (currentTotal + sectionTokens <= maxTokens) {
        kept.push(section);
        currentTotal += sectionTokens;
      } else {
        const remainingTokens = maxTokens - currentTotal;
        if (remainingTokens > 50) {
          kept.push(this.truncateText(section, remainingTokens) + "\n[... 内容已压缩 ...]");
        }
        break;
      }
    }

    const compressedContext = kept.join("\n\n");
    console.log(
      `[ContextBuilder] 压缩完成：${currentTokens} -> ${estimateTokens(compressedContext)} tokens`,
    );
    return compressedContext;
  }

  /** 按字符比例截断文本到指定 token 数（教学版，生产环境用真实 tokenizer） */
  truncateText(text: string, maxTokens: number): string {
    const total = estimateTokens(text);
    const charPerToken = total > 0 ? text.length / total : 4;
    return text.slice(0, Math.floor(maxTokens * charPerToken));
  }
}

// ── 完整演示（无需 API key） ─────────────────────────────────────────
async function main() {
  console.log("=".repeat(80));
  console.log("ContextBuilder 基础使用示例（GSSC 流水线）");
  console.log("=".repeat(80) + "\n");

  // 1. 创建 ContextBuilder（默认配置）
  const builder = new ContextBuilder();

  // 2. 准备各信息源
  const conversationHistory: ChatMessage[] = [
    { role: "user", content: "我正在开发一个数据分析工具" },
    { role: "assistant", content: "很好！数据分析工具通常需要处理大量数据。您计划使用什么技术栈？" },
    { role: "user", content: "我打算使用 Python 和 Pandas，已经完成了 CSV 读取模块" },
    { role: "assistant", content: "不错的选择！Pandas 在数据处理方面非常强大。接下来您可能需要考虑数据清洗和转换。" },
  ];

  const memories = [
    { content: "记忆：用户正在开发数据分析工具，使用 Python 和 Pandas", importance: 0.8 },
    { content: "记忆：已完成 CSV 读取模块的开发", importance: 0.7 },
  ];

  const evidence = [
    "Pandas 内存优化的核心策略包括：1. 使用合适的数据类型（如 category 代替 object）2. 分块读取大文件 3. 使用 chunksize 参数",
    "数据类型优化可以显著减少内存占用。例如，将 int64 降级为 int32 可以节省 50% 的内存。",
  ];

  const toolDescriptions = [
    "- calculator：执行精确的数学表达式计算，如 \"2+3*4\"",
    "- search：网页搜索引擎，当需要回答关于时事、事实以及模型知识库中找不到的信息时使用",
  ];

  // 3. 构建上下文
  console.log("构建上下文（maxTokens=3000）...\n");
  const result = builder.build({
    userQuery: "如何优化 Pandas 的内存占用？",
    conversationHistory,
    memories,
    evidence,
    toolDescriptions,
    systemInstructions:
      "你是一位资深的 Python 数据工程顾问。你的回答需要：1) 提供具体可行的建议 2) 解释技术原理 3) 给出代码示例",
  });

  console.log("=".repeat(80));
  console.log("构建的上下文（结构化字符串）：");
  console.log("=".repeat(80));
  console.log(result.text);
  console.log("=".repeat(80));
  console.log();

  // 4. 组装成的消息列表（直接传给 LlmClient.chat / ReActAgent）
  console.log("组装成的消息列表：");
  for (const msg of result.messages) {
    console.log(`  [${msg.role}] ${msg.content.length > 60 ? msg.content.slice(0, 60) + "..." : msg.content}`);
  }
  console.log(`\n统计：汇集 ${result.stats.gathered} 个信息包，选中 ${result.stats.selected} 个，` +
    `占用 ${result.stats.tokensUsed} tokens，压缩：${result.stats.compressed}`);
  console.log();

  // 5. Select + Compress 演示：极端小的预算
  console.log("=".repeat(80));
  console.log("Select + Compress 演示（maxTokens=150，reserveRatio=0）");
  console.log("=".repeat(80));
  const tinyBuilder = new ContextBuilder({ maxTokens: 150, reserveRatio: 0, minRelevance: 0 });
  const tinyResult = tinyBuilder.build({
    userQuery: "如何优化 Pandas 的内存占用？",
    systemInstructions: "你是一位资深的数据工程顾问。",
    evidence: [
      "证据一：" + "要点 ".repeat(25),
      "证据二：" + "要点 ".repeat(25),
      "证据三：" + "要点 ".repeat(25),
    ],
  });
  console.log(`（Select 贪心填充后：${tinyResult.stats.tokensUsed} tokens，压缩：${tinyResult.stats.compressed}）`);

  // 构造一段明显超限的上下文，直接演示 compress 的兜底截断
  const longContext = [
    "[Role & Policies]\n你是一位资深的数据工程顾问。",
    "[Task]\n如何优化 Pandas 的内存占用？",
    "[Evidence]\n" + "非常长的证据内容。".repeat(60),
    "[Output]\n请基于以上信息，提供准确、有据的回答。",
  ].join("\n\n");
  console.log(`\n原始上下文：${estimateTokens(longContext)} tokens，预算 150，执行 compress()：\n`);
  const compressed = tinyBuilder.compress(longContext, 150);
  console.log(compressed);
  console.log(`\n压缩结果：${estimateTokens(compressed)} tokens\n`);

  console.log("✅ ContextBuilder 演示完成！");
  console.log("提示：result.messages 可直接作为 ChatRequest.messages 传给 LlmClient，");
  console.log("      也可以用 result.text 作为 ReActAgent 的 systemPrompt（见 context-agent.ts）。");
}

// 仅当直接执行本文件时运行演示（被 import 时静默，方便测试引用）
const isMain = process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
