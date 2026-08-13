/**
 * 第 9 章：ContextBuilder 与 Agent 集成（对应原书 02_context_builder_with_agent.py
 * 与 04_note_tool_integration.py）
 *
 * ContextAwareAgent 在每一轮对话前：
 *   1. 从 NoteTool 检索相关笔记（blocker 优先 + 关键词搜索）；
 *   2. 把系统提示词、工具描述、历史消息、笔记组装成 ContextPacket；
 *   3. ContextBuilder 走完 GSSC 流水线，产出结构化上下文；
 *   4. 用结构化上下文作为 systemPrompt，交给 ReActAgent 带工具执行。
 *
 * 需要 API key（README 有说明）。运行：
 *   npx tsx chapters/chapter09-context-engineering/code/context-agent.ts
 */
import {
  LlmClient,
  ReActAgent,
  ToolRegistry,
  configFromEnv,
  loadEnvFile,
  type ChatMessage,
  type Tool,
} from "../../../src/index.js";
import { ContextBuilder, type BuildResult, type ContextConfig, type ContextPacket } from "./context-builder.js";
import { NoteTool, createNoteTool, type NoteDetail } from "./note-tool.js";
import { createTerminalTool } from "./terminal-tool.js";

export interface ContextAwareAgentOptions {
  /** Agent 的角色定位与行为准则（进入 [Role & Policies] 分区） */
  systemPrompt: string;
  /** 供 Agent 调用的工具（terminal / note_tool 等） */
  tools?: Tool[];
  /** 上下文构建器配置（预算、权重等） */
  contextConfig?: Partial<ContextConfig>;
  /** ReAct 最大迭代轮数 */
  maxSteps?: number;
  /** 每轮对话前是否从 NoteTool 检索相关笔记注入上下文 */
  enableNoteRecall?: boolean;
  /** enableNoteRecall 时使用的 NoteTool 实例 */
  noteTool?: NoteTool;
}

export interface AgentRunResult {
  answer: string;
  steps: Awaited<ReturnType<ReActAgent["run"]>>["steps"];
  totalTokens: number;
  /** 本轮上下文构建统计（汇集/选中/token 用量） */
  contextStats: BuildResult["stats"];
}

/**
 * ContextAwareAgent：上下文感知智能体。
 * 把"上下文管理"从"调用 LLM"中解耦出来——ContextBuilder 是大脑的
 * "工作台整理工"，ReActAgent 只负责在整理好的工作台上干活。
 */
export class ContextAwareAgent {
  private readonly llm: LlmClient;
  private readonly builder: ContextBuilder;
  private readonly tools: ToolRegistry;
  private readonly systemPrompt: string;
  private readonly maxSteps: number;
  private readonly enableNoteRecall: boolean;
  private readonly noteTool: NoteTool | undefined;
  private history: ChatMessage[] = [];

  constructor(llm: LlmClient, options: ContextAwareAgentOptions) {
    this.llm = llm;
    this.builder = new ContextBuilder(options.contextConfig);
    this.tools = new ToolRegistry().registerAll(options.tools ?? []);
    this.systemPrompt = options.systemPrompt;
    this.maxSteps = options.maxSteps ?? 8;
    this.enableNoteRecall = options.enableNoteRecall ?? false;
    this.noteTool = options.noteTool;
  }

  async run(userInput: string): Promise<AgentRunResult> {
    // 1. 从 NoteTool 检索相关笔记（blocker 优先 + 关键词搜索），转为 ContextPacket
    const notePackets = this.enableNoteRecall && this.noteTool
      ? await this.retrieveNotePackets(userInput)
      : [];

    // 2. GSSC 流水线：Gather → Select → Structure → Compress
    const context = this.builder.build({
      userQuery: userInput,
      conversationHistory: this.history,
      systemInstructions: this.systemPrompt,
      toolDescriptions: this.tools.list().map((t) => `- ${t.name}：${t.description}`),
      customPackets: notePackets,
    });

    // 3. 用结构化上下文作为 systemPrompt，交给 ReActAgent 带工具执行
    const agent = new ReActAgent(this.llm, {
      systemPrompt: context.text,
      tools: this.tools,
      maxSteps: this.maxSteps,
    });
    const result = await agent.run(userInput);

    // 4. 更新对话历史（保留最近 10 轮）
    this.history.push({ role: "user", content: userInput });
    this.history.push({ role: "assistant", content: result.answer });
    if (this.history.length > 20) this.history = this.history.slice(-20);

    return {
      answer: result.answer,
      steps: result.steps,
      totalTokens: result.totalTokens,
      contextStats: context.stats,
    };
  }

  /** 检索相关笔记并转换为 ContextPacket（blocker > action > conclusion 的相关性映射） */
  private async retrieveNotePackets(query: string): Promise<ContextPacket[]> {
    const relevanceMap: Record<string, number> = {
      blocker: 0.9,
      action: 0.8,
      task_state: 0.75,
      conclusion: 0.7,
    };
    const toPacket = (note: NoteDetail): ContextPacket => ({
      content: `[笔记：${note.metadata.title}]\n类型：${note.metadata.type}\n\n${note.content}`,
      timestamp: new Date(note.metadata.updatedAt),
      tokenCount: Math.floor(note.content.length / 4),
      relevanceScore: relevanceMap[note.metadata.type] ?? 0.6,
      metadata: { type: "note", noteType: note.metadata.type, noteId: note.metadata.id },
    });

    const noteTool = this.noteTool;
    if (!noteTool) return [];
    try {
      const blockers = await noteTool.list({ noteType: "blocker", limit: 2 });
      const searchResults = await noteTool.search({ query, limit: 3 });

      // 合并去重（blocker 优先，保留原顺序）
      const merged = new Map<string, NoteDetail>();
      for (const meta of blockers) {
        try {
          merged.set(meta.id, await noteTool.read(meta.id));
        } catch {
          /* 单条读取失败不影响整体 */
        }
      }
      for (const note of searchResults) {
        if (!merged.has(note.metadata.id)) merged.set(note.metadata.id, note);
      }
      return [...merged.values()].slice(0, 3).map(toPacket);
    } catch (err) {
      console.error(`[WARNING] 笔记检索失败：${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }
}

// ── 完整演示（需要 API key） ─────────────────────────────────────────
async function main() {
  loadEnvFile();
  let llm: LlmClient;
  try {
    llm = new LlmClient(configFromEnv());
  } catch {
    console.log("未检测到 API 配置。请在项目根目录 .env 中设置（参考 .env.example）：");
    console.log("  OPENAI_BASE_URL=https://api.deepseek.com/v1");
    console.log("  OPENAI_API_KEY=sk-your-key-here");
    console.log("  OPENAI_MODEL=deepseek-chat");
    return;
  }

  // 演示工作区：临时目录，避免污染项目目录
  const { mkdtemp } = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const fs = await import("node:fs/promises");

  const workspace = await mkdtemp(path.join(os.tmpdir(), "hello-agents-ch9-agent-"));
  await fs.mkdir(path.join(workspace, "src"), { recursive: true });
  await fs.writeFile(
    path.join(workspace, "src", "user_service.ts"),
    "// TODO: 参数校验缺失\n// TODO: 错误处理需要统一\nexport class UserService {\n  findByEmail(email: string) { /* TODO: 加索引 */ return email; }\n}\n",
    "utf-8",
  );

  // 预置一条历史笔记，演示跨轮次/跨会话的上下文延续
  const notes = await NoteTool.open(workspace);
  await notes.create({
    title: "项目启动 - 技术栈已定",
    content: "项目采用 TypeScript + Node.js，已完成用户模块骨架。",
    noteType: "task_state",
    tags: ["setup"],
  });

  const agent = new ContextAwareAgent(llm, {
    systemPrompt:
      "你是代码库维护助手。职责：1) 使用 terminal 工具按需探索文件系统（ls/find/grep 等只读命令）；" +
      "2) 使用 note_tool 记录发现的问题与任务；3) 回答时说明依据来源（笔记或文件）。",
    tools: [createTerminalTool({ workspace }), createNoteTool(notes)],
    enableNoteRecall: true,
    noteTool: notes,
    contextConfig: { maxTokens: 4000 },
  });

  console.log("=".repeat(80));
  console.log("ContextAwareAgent 演示");
  console.log("=".repeat(80));

  // 第一轮：Agent 自主探索 + 记录笔记
  console.log('\n👤 用户：请探索项目结构，找出 src 目录下所有的 TODO 项，');
  console.log('     并把发现记录为一条 blocker 笔记。\n');
  const r1 = await agent.run(
    "请探索项目结构，找出 src 目录下所有的 TODO 项，并把发现记录为一条 blocker 笔记。",
  );
  console.log("🤖 助手：", r1.answer);
  console.log(`（本轮上下文：汇集 ${r1.contextStats.gathered} 个信息包，` +
    `选中 ${r1.contextStats.selected} 个，占用 ${r1.contextStats.tokensUsed} tokens）`);
  printSteps(r1.steps);

  // 第二轮：验证上下文延续——笔记与历史被自动注入
  console.log('\n👤 用户：我们之前发现了哪些 TODO 项？应该优先处理哪个？\n');
  const r2 = await agent.run("我们之前发现了哪些 TODO 项？应该优先处理哪个？");
  console.log("🤖 助手：", r2.answer);
  console.log(`（本轮上下文：汇集 ${r2.contextStats.gathered} 个信息包，` +
    `选中 ${r2.contextStats.selected} 个，占用 ${r2.contextStats.tokensUsed} tokens）`);

  // 展示笔记落盘情况
  const summary = await notes.summary();
  console.log("\n📊 笔记摘要：");
  console.log(JSON.stringify(summary, null, 2));
}

/** 打印 ReAct 执行轨迹（调试上下文质量的第一现场） */
function printSteps(steps: Awaited<ReturnType<ReActAgent["run"]>>["steps"]) {
  console.log("\n===== 执行轨迹 =====");
  steps.forEach((step, i) => {
    console.log(`\n[第 ${i + 1} 轮]`);
    for (const call of step.toolCalls) {
      console.log(`工具调用：${call.function.name}(${call.function.arguments.slice(0, 120)})`);
    }
  });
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
