/**
 * 第 16 章 毕业设计示例：个人学习助理（Personal Study Assistant）
 *
 * 这是全书知识的一个最小综合运用，把前面章节的核心技术串成一个完整应用：
 *   - ReActAgent（第 4/7 章）：推理-行动循环，由核心库 src/agents/react-agent.ts 提供；
 *   - 工具系统（第 4/7 章）：calculator（核心库内置）/ manage_notes / search / save_memory；
 *   - 长期记忆（第 8 章）：JSON 文件持久化，跨会话记忆沉淀（MemoryStore）；
 *   - 上下文工程（第 9 章）：历史压缩 + 记忆注入提示词（PersonalAssistant.composeUserMessage）；
 *   - 多轮对话（第 1 章）：会话循环，历史由外层负责维护。
 *
 * 两种运行模式：
 *   MOCK_LLM=1 npx tsx chapters/chapter16-capstone/code/personal-assistant.ts
 *     —— Mock 模式：脚本化 LLM（MockLlm），无需 API key，
 *        完整演示「多轮对话 + 工具调用 + 记忆沉淀 + 跨会话记忆」；
 *   npx tsx chapters/chapter16-capstone/code/personal-assistant.ts
 *     —— 真实模式：读取 .env 配置，调用真实 LLM，由模型自主决策。
 *
 * 测试：npx vitest run chapters/chapter16-capstone
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LlmClient,
  ReActAgent,
  ToolError,
  ToolRegistry,
  calculatorTool,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import type {
  AgentResult,
  ChatRequest,
  ChatResponse,
  Tool,
  ToolCall,
} from "../../../src/index.js";

// ---------------------------------------------------------------------------
// 1. 长期记忆：JSON 文件持久化（第 8 章 记忆与检索）
// ---------------------------------------------------------------------------

/** 一条长期记忆：键值对 + 更新时间 */
export interface MemoryEntry {
  key: string;
  value: string;
  updatedAt: string;
}

/**
 * 长期记忆存储：把「关于用户的持久信息」沉淀到本地 JSON 文件。
 * 与「笔记」的区别：笔记是会话内的随手记录，记忆是跨会话的长期档案。
 * 教学实现用单文件 JSON；进阶可换 SQLite / 向量数据库（见 README 16.7）。
 */
export class MemoryStore {
  private readonly entries = new Map<string, MemoryEntry>();

  private constructor(private readonly filePath: string) {}

  /** 从 JSON 文件加载记忆；文件不存在或内容损坏时从空记忆开始 */
  static async load(filePath: string): Promise<MemoryStore> {
    const store = new MemoryStore(filePath);
    try {
      const raw = await readFile(filePath, "utf-8");
      const parsed = JSON.parse(raw) as { entries?: MemoryEntry[] };
      for (const entry of parsed.entries ?? []) {
        if (entry && typeof entry.key === "string" && typeof entry.value === "string") {
          store.entries.set(entry.key, entry);
        }
      }
    } catch (err) {
      const code = err instanceof Error && "code" in err ? String((err as { code?: unknown }).code) : "";
      if (code === "ENOENT" || err instanceof SyntaxError) {
        return store; // 首次使用 / 文件损坏：从空记忆开始
      }
      throw err;
    }
    return store;
  }

  /** 写入（或覆盖）一条记忆，并立即持久化到磁盘 */
  async set(key: string, value: string): Promise<void> {
    this.entries.set(key, { key, value, updatedAt: new Date().toISOString() });
    await this.persist();
  }

  /** 读取一条记忆 */
  get(key: string): string | undefined {
    return this.entries.get(key)?.value;
  }

  /** 列出全部记忆 */
  list(): MemoryEntry[] {
    return [...this.entries.values()];
  }

  /** 清空全部记忆（mock 演示前调用，保证结果可复现） */
  async clear(): Promise<void> {
    this.entries.clear();
    await this.persist();
  }

  /** 序列化为 JSON 写入磁盘（目录不存在时自动创建） */
  async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify({ entries: this.list() }, null, 2), "utf-8");
  }

  /** 转为注入提示词的文本（空记忆返回空串） */
  toPromptText(): string {
    const entries = this.list();
    if (entries.length === 0) return "";
    return entries.map((e) => `- ${e.key}：${e.value}`).join("\n");
  }
}

// ---------------------------------------------------------------------------
// 2. 工具定义（第 4 章 工具系统）
// ---------------------------------------------------------------------------

/**
 * 长期记忆工具：Agent 发现用户的持久信息（名字、学校、目标、喜好……）时，
 * 主动写入 JSON 记忆库。这是「记忆沉淀」的入口——记忆由 Agent 自己决定写入。
 */
export function saveMemoryTool(memory: MemoryStore): Tool<{ key: string; value: string }, { saved: string }> {
  return {
    name: "save_memory",
    description:
      "把关于用户的长期信息写入记忆库（持久化到 JSON 文件，跨会话有效）。" +
      "当用户自我介绍（名字、职业、学校、喜好、目标等）或明确要求记住某事时调用。" +
      "key 是信息类别（如 name/school/hobby/goal），value 是具体内容。",
    parameters: {
      type: "object",
      properties: {
        key: { type: "string", description: "信息类别，如 name、school、hobby" },
        value: { type: "string", description: "要记住的具体内容" },
      },
      required: ["key", "value"],
    },
    async execute(args) {
      if (!args.key || !args.value) {
        throw new ToolError("save_memory", "key 和 value 不能为空");
      }
      await memory.set(args.key, args.value);
      return { saved: `${args.key}=${args.value}` };
    },
  };
}

/**
 * 笔记工具：会话内的随手笔记（add / list），保存在内存中。
 * 注意与长期记忆的分工：笔记是用户明确要求记录的内容，记忆是 Agent 主动沉淀的信息。
 */
export function notesTool(): Tool<{ action: string; content?: string }, unknown> {
  const notes: string[] = [];
  return {
    name: "manage_notes",
    description:
      "管理用户的会话笔记。action=add 时新增一条笔记（content 为笔记内容）；" +
      "action=list 时列出全部笔记。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["add", "list"],
          description: "add=新增笔记，list=列出笔记",
        },
        content: { type: "string", description: "笔记内容（action=add 时必填）" },
      },
      required: ["action"],
    },
    execute(args) {
      if (args.action === "add") {
        if (!args.content) {
          throw new ToolError("manage_notes", "add 操作缺少 content");
        }
        notes.push(args.content);
        return { added: args.content, count: notes.length };
      }
      if (args.action === "list") {
        return { notes };
      }
      throw new ToolError("manage_notes", `未知 action：${String(args.action)}`);
    },
  };
}

/** 内置迷你知识库：搜索工具的确定性数据源（教学用；换真实搜索 API 只需替换 execute） */
const KNOWLEDGE_BASE: Array<{ title: string; content: string }> = [
  {
    title: "ReAct",
    content:
      "ReAct（Reasoning + Acting）是 2022 年提出的智能体范式，让模型交替进行思考（Thought）与行动（Action），用工具的观察（Observation）修正推理，显著降低幻觉。",
  },
  {
    title: "图灵测试",
    content:
      "图灵测试由艾伦·图灵于 1950 年提出：如果一台机器在对话中让人类无法分辨它是机器还是人，就认为它通过了测试。",
  },
  {
    title: "RAG",
    content:
      "RAG（检索增强生成）先从外部知识库检索相关文档，再把检索结果注入提示词，让模型基于事实回答，减少幻觉。",
  },
  {
    title: "多智能体协作",
    content:
      "多智能体系统让多个各司其职的 Agent 通过消息通信协作，例如规划者负责拆解任务、执行者负责落地、评审者负责把关。",
  },
  {
    title: "Transformer",
    content:
      "Transformer 是 2017 年提出的神经网络架构，以自注意力机制为核心，是现代大语言模型的基础。",
  },
];

/** 检索打分：query 与条目标题/内容的字符重合度（确定性、可解释的教学实现） */
function matchScore(query: string, entry: { title: string; content: string }): number {
  const q = query.toLowerCase();
  const title = entry.title.toLowerCase();
  let score = 0;
  if (q.includes(title)) score += 100;
  if (title.split(/\s+/).some((word) => word.length > 1 && q.includes(word))) score += 50;
  for (const ch of title) {
    if (ch !== " " && q.includes(ch)) score += 1;
  }
  return score;
}

/** 搜索工具：在内置知识库中检索概念解释 */
export function searchTool(): Tool<{ query: string }, unknown> {
  return {
    name: "search",
    description: "在内置知识库中检索概念解释。当用户问「什么是 XX」或要求查找资料时调用。",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "检索关键词或问题" } },
      required: ["query"],
    },
    execute(args) {
      if (!args.query) {
        throw new ToolError("search", "缺少 query 参数");
      }
      let best: { entry: (typeof KNOWLEDGE_BASE)[number]; score: number } | undefined;
      for (const entry of KNOWLEDGE_BASE) {
        const score = matchScore(args.query, entry);
        if (!best || score > best.score) {
          best = { entry, score };
        }
      }
      if (!best || best.score === 0) {
        return { found: false, message: `知识库中没有找到与「${args.query}」相关的内容。` };
      }
      return { found: true, title: best.entry.title, content: best.entry.content };
    },
  };
}

// ---------------------------------------------------------------------------
// 3. 系统提示词（毕业设计的关键手艺：角色、职责、行为准则一次说清）
// ---------------------------------------------------------------------------

export const SYSTEM_PROMPT = `你是「小知」，一名贴心可靠的个人学习助理，会长期陪伴用户学习。

你的职责：
1. 答疑解惑：回答学习中的问题。需要精确算术时调用 calculator 工具，需要查概念资料时调用 search 工具；
2. 记录整理：用户要求记笔记时调用 manage_notes 工具；
3. 长期陪伴：发现用户的持久信息（名字、学校、目标、喜好）时调用 save_memory 工具写入长期记忆。

行为准则：
- 每条用户消息开头可能带有 [长期记忆] 与 [近期对话] 小节，那是对你记忆的注入，回答时自然运用其中的信息，不要复述这些标签；
- 工具返回以 "Error:" 开头时不要放弃，换一种参数重试一次；
- 回答简洁、口语化，像一位耐心的人类助教；
- 涉及用户个人信息时，优先以 [长期记忆] 中的记录为准，不要编造。`;

// ---------------------------------------------------------------------------
// 4. Mock LLM：脚本化「思考-工具调用-回答」，无 API key 也能实跑完整演示
// ---------------------------------------------------------------------------

/**
 * 脚本化 Mock LLM：不联网，按固定剧本模拟模型的决策。
 * 它继承 LlmClient 并覆盖 chat()，因此可以原样传给 ReActAgent——
 * 「Mock 换真实」只改一行代码（见 main()）。
 * 剧本覆盖：自我介绍→存记忆、算术→计算器、记笔记/列笔记、搜索、问名字→读记忆。
 */
export class MockLlm extends LlmClient {
  /** 收到的全部请求（测试用：断言消息构造是否正确） */
  readonly requests: ChatRequest[] = [];
  /** 最近一次发出的工具调用名（tool 结果回来时决定如何作答） */
  private pendingTool: string | null = null;
  private callSeq = 0;

  constructor() {
    super({ baseUrl: "http://mock.local/v1", apiKey: "mock-key", model: "mock-model", maxRetries: 0 });
  }

  override async chat(request: ChatRequest): Promise<ChatResponse> {
    // 保存副本而非引用：ReActAgent 会复用同一个 messages 数组并逐步追加，
    // 直接存引用会导致事后观察到的不是请求时刻的内容（调试/测试的重要细节）。
    this.requests.push({ ...request, messages: request.messages.map((m) => ({ ...m })) });
    const last = request.messages.at(-1);
    if (last?.role === "tool") {
      return this.replyToToolResult(last.content);
    }
    return this.decideAction(last?.content ?? "");
  }

  /** 用户回合：按剧本决定「直接回答」还是「调用工具」 */
  private decideAction(text: string): ChatResponse {
    // 意图判断只看 [当前问题] 小节：[长期记忆] 与 [近期对话] 是注入的上下文，
    // 不是用户的新意图（否则历史里的「我叫小明」会被误判成新的自我介绍）。
    const QUESTION_MARKER = "[当前问题]";
    const question = text.includes(QUESTION_MARKER)
      ? text.slice(text.indexOf(QUESTION_MARKER) + QUESTION_MARKER.length).trim()
      : text;
    // 规则 0：询问名字/是否记得自己 → 从注入的记忆（全文）里找答案（放在自我介绍之前，
    // 防止「我叫什么名字」被误判成自我介绍）
    if (/我叫什么|我的名字|记得我吗|认识我吗/.test(question)) {
      const name = /(?:名字|name)[:：]\s*(\S+)/.exec(text)?.[1];
      return this.textResponse(
        name ? `当然记得！你叫${name}。` : "抱歉，我还没有你的个人信息，先做个自我介绍吧？",
      );
    }
    // 规则 1：自我介绍 → 沉淀长期记忆（save_memory 工具）
    const nameMatch = /(?:我叫|我是)(?!什么)\s*([一-龥A-Za-z]{2,20})/.exec(question);
    if (nameMatch?.[1]) {
      this.pendingTool = "save_memory";
      return this.toolCallResponse(
        "save_memory",
        { key: "name", value: nameMatch[1] },
        "用户做了自我介绍，先调用 save_memory 把名字沉淀到长期记忆。",
      );
    }
    // 规则 2：算术请求 → 计算器工具（LLM 不擅长精确算术）
    const mathMatch = /(\d[\d\s+\-*/()^%.]*\d)/.exec(question);
    if (/算|计算|等于/.test(question) && mathMatch?.[1]) {
      this.pendingTool = "calculator";
      return this.toolCallResponse(
        "calculator",
        { expression: mathMatch[1] },
        "这是一个算术问题，精确计算交给 calculator 工具。",
      );
    }
    // 规则 3：记笔记
    const noteMatch = /(?:笔记|备忘)[:：]?\s*(.+)/.exec(question);
    if (/记(?:一条|下|个)?(?:笔记|备忘)/.test(question) && noteMatch?.[1]) {
      this.pendingTool = "manage_notes";
      return this.toolCallResponse(
        "manage_notes",
        { action: "add", content: noteMatch[1] },
        "用户想记一条笔记，调用 manage_notes。",
      );
    }
    // 规则 4：列出笔记
    if (/有哪些笔记|列出笔记|我的笔记/.test(question)) {
      this.pendingTool = "manage_notes";
      return this.toolCallResponse("manage_notes", { action: "list" }, "用户想查看笔记列表。");
    }
    // 规则 5：查资料 → 搜索工具
    if (/搜索|查一下|什么是|介绍一下|是谁/.test(question)) {
      this.pendingTool = "search";
      return this.toolCallResponse("search", { query: question }, "用户想查资料，调用 search 工具。");
    }
    // 兜底：闲聊式直接回答
    return this.textResponse(
      "你好！我是你的学习助理，可以帮你计算、记笔记、查资料，也会记住关于你的重要信息。有什么可以帮你的吗？",
    );
  }

  /** 工具回合：根据工具结果生成最终回答 */
  private replyToToolResult(content: string): ChatResponse {
    const tool = this.pendingTool;
    this.pendingTool = null;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(content) as Record<string, unknown>;
    } catch {
      return this.textResponse(`工具返回了无法解析的结果：${content.slice(0, 100)}`);
    }
    switch (tool) {
      case "calculator": {
        const result = typeof parsed.result === "number" ? String(parsed.result) : "?";
        return this.textResponse(`算好了：结果是 ${result}。还有什么要算的吗？`);
      }
      case "save_memory":
        return this.textResponse("好的，我已经记住了，下次见面也忘不了。");
      case "manage_notes": {
        const added = typeof parsed.added === "string" ? parsed.added : undefined;
        if (added !== undefined) {
          return this.textResponse(`已记下笔记：「${added}」。`);
        }
        const notes = Array.isArray(parsed.notes)
          ? parsed.notes.filter((n): n is string => typeof n === "string")
          : [];
        if (notes.length === 0) {
          return this.textResponse("你目前没有笔记。");
        }
        return this.textResponse(`你目前有 ${notes.length} 条笔记：\n${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}`);
      }
      case "search": {
        if (parsed.found !== true) {
          return this.textResponse(typeof parsed.message === "string" ? parsed.message : "没找到相关资料。");
        }
        return this.textResponse(`查到啦！「${String(parsed.title)}」：${String(parsed.content)}`);
      }
      default:
        return this.textResponse("（Mock LLM 未识别该工具结果）");
    }
  }

  /** 构造一个纯文本回复 */
  private textResponse(content: string): ChatResponse {
    this.callSeq += 1;
    return {
      id: `mock-${this.callSeq}`,
      model: "mock-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
  }

  /** 构造一个带工具调用的回复 */
  private toolCallResponse(name: string, args: Record<string, unknown>, thought: string): ChatResponse {
    this.callSeq += 1;
    const toolCall: ToolCall = {
      id: `call_${this.callSeq}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    };
    return {
      id: `mock-${this.callSeq}`,
      model: "mock-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: thought, tool_calls: [toolCall] },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
  }
}

// ---------------------------------------------------------------------------
// 5. 个人助理：多轮对话 + 上下文组装（第 9 章 上下文工程）
// ---------------------------------------------------------------------------

/** 近期对话最多保留的轮数（历史压缩：控制上下文长度） */
const MAX_HISTORY_TURNS = 6;

/**
 * 个人助理：把 ReActAgent 包装成多轮对话应用。
 * ReActAgent 每次 run 都从零构建消息列表，因此「长期记忆」与「对话历史」
 * 由外层负责注入——这正是第 9 章上下文工程的核心手法：
 * 组装（记忆 + 历史 + 当前问题）→ 注入 → 调用模型。
 */
export class PersonalAssistant {
  private readonly history: Array<{ user: string; assistant: string }> = [];

  constructor(
    private readonly agent: ReActAgent,
    private readonly memory: MemoryStore,
  ) {}

  /** 多轮对话入口：组装上下文后交给 ReAct Agent，并把本轮问答记入历史 */
  async chat(userInput: string): Promise<AgentResult> {
    const result = await this.agent.run(this.composeUserMessage(userInput));
    this.history.push({ user: userInput, assistant: result.answer });
    if (this.history.length > MAX_HISTORY_TURNS) {
      this.history.shift(); // 超过上限淘汰最旧一轮
    }
    return result;
  }

  /** 上下文组装：长期记忆 → 近期对话 → 当前问题 */
  private composeUserMessage(userInput: string): string {
    const sections: string[] = [];
    const memoryText = this.memory.toPromptText();
    if (memoryText) {
      sections.push(`[长期记忆]\n${memoryText}`);
    }
    if (this.history.length > 0) {
      const historyText = this.history
        .map((h) => `用户：${h.user}\n助手：${h.assistant}`)
        .join("\n");
      sections.push(`[近期对话]\n${historyText}`);
    }
    sections.push(`[当前问题]\n${userInput}`);
    return sections.join("\n\n");
  }
}

// ---------------------------------------------------------------------------
// 6. 演示入口：Mock 模式（MOCK_LLM=1）与真实模式共用同一套代码
// ---------------------------------------------------------------------------

/** 长期记忆文件位置：本章 code/data/memory.json */
const MEMORY_FILE = join(dirname(fileURLToPath(import.meta.url)), "data", "memory.json");

/** 演示剧本：覆盖 多轮对话 + 三类工具调用 + 记忆沉淀 + 跨会话记忆 */
const DEMO_TURNS = [
  "你好！我叫小明，从今天起请你当我的学习助理。",
  "帮我算一下：128 * 37 - 45 等于多少？",
  "帮我记一条笔记：明天下午三点开组会，记得带周报。",
  "搜索一下：什么是 ReAct？",
  "我有哪些笔记？",
  "我叫什么名字？",
];

/** 组装一套「助手 + Agent」：工具注册表是两者共享的装配点 */
function buildAssistant(llm: LlmClient, memory: MemoryStore): PersonalAssistant {
  const tools = new ToolRegistry().registerAll([
    calculatorTool, // 核心库内置（第 4 章）
    notesTool(),
    searchTool(),
    saveMemoryTool(memory),
  ]);
  const agent = new ReActAgent(llm, {
    systemPrompt: SYSTEM_PROMPT,
    tools,
    maxSteps: 6,
  });
  return new PersonalAssistant(agent, memory);
}

/** 跑一轮会话并打印工具调用轨迹（trace 是排错第一现场，第 4 章） */
async function runSession(assistant: PersonalAssistant, turns: string[], label: string): Promise<void> {
  console.log(`\n========== ${label} ==========`);
  for (const input of turns) {
    console.log(`\n用户：${input}`);
    const result = await assistant.chat(input);
    for (const step of result.steps) {
      for (const call of step.toolCalls) {
        console.log(`  [工具] ${call.function.name}(${call.function.arguments})`);
      }
    }
    console.log(`助手：${result.answer}`);
  }
}

async function main(): Promise<void> {
  const useMock = process.env.MOCK_LLM === "1";
  console.log(
    useMock
      ? "== Mock 模式（MOCK_LLM=1）：脚本化 LLM，无需 API key =="
      : "== 真实模式：读取 .env 配置调用真实 LLM ==",
  );

  // Mock 与真实只差这一处选择（MockLlm 与 LlmClient 接口一致）
  let llm: LlmClient;
  if (useMock) {
    llm = new MockLlm();
  } else {
    loadEnvFile();
    llm = new LlmClient(configFromEnv());
  }

  // 加载长期记忆；mock 模式先清空，保证演示结果可复现
  const memory = await MemoryStore.load(MEMORY_FILE);
  if (useMock) {
    await memory.clear();
  }

  // 会话一：多轮对话 + 工具调用 + 记忆沉淀
  const session1 = buildAssistant(llm, memory);
  await runSession(session1, DEMO_TURNS, "会话一：完整演示");

  // 会话二：模拟重启——重新加载记忆文件、创建全新实例，
  // 验证长期记忆跨会话有效（这就是「记忆沉淀」的意义）
  const memory2 = await MemoryStore.load(MEMORY_FILE);
  const session2 = buildAssistant(llm, memory2);
  await runSession(session2, ["还记得我吗？"], "会话二：重启后（验证记忆持久化）");

  // 展示记忆文件内容
  const raw = await readFile(MEMORY_FILE, "utf-8");
  console.log(`\n========== 长期记忆文件（${MEMORY_FILE}）==========`);
  console.log(raw);
}

// 直接运行本文件时执行演示；被测试导入时不执行
const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
