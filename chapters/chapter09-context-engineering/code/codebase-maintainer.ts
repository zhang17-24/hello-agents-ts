/**
 * 第 9 章：长程智能体实战 —— 代码库维护助手（对应原书 codebase_maintainer.py
 * 与 06_three_day_workflow.py）
 *
 * 整合本章三大组件，解决长时程任务的三类挑战：
 * - 信息量超出上下文窗口 → TerminalTool 即时（JIT）按需探索；
 * - 跨会话状态管理 → NoteTool 持久化笔记（跨多次运行仍然保留）；
 * - 上下文质量与相关性 → ContextBuilder 智能筛选与组织。
 *
 * 工作模式（与原书一致）：
 * - explore：探索代码库结构（find/ls）
 * - analyze：分析代码质量（wc -l 统计 + grep TODO）
 * - plan：回顾任务笔记，规划下一步
 * - auto：根据用户输入自主决策
 *
 * 需要 API key（README 有说明）。运行：
 *   npx tsx chapters/chapter09-context-engineering/code/codebase-maintainer.ts
 *
 * 与原书的差异：原书 CodebaseMaintainer 还挂载了 MemoryTool / RAGTool，
 * 本项目的 TS 版聚焦"终端探索 + 结构化笔记 + 上下文构建"这条主线，
 * 并把嵌入模型配置（TF-IDF 等）整段省略——语义记忆不在本章范围。
 */
import {
  LlmClient,
  ReActAgent,
  ToolRegistry,
  configFromEnv,
  loadEnvFile,
  type ChatMessage,
} from "../../../src/index.js";
import { ContextBuilder, type ContextConfig, type ContextPacket } from "./context-builder.js";
import { NoteTool, createNoteTool } from "./note-tool.js";
import { TerminalTool, createTerminalTool } from "./terminal-tool.js";

/** 运行模式 */
export type MaintainerMode = "auto" | "explore" | "analyze" | "plan";

export interface CodebaseMaintainerOptions {
  /** 项目名（决定笔记目录名与系统提示词） */
  projectName: string;
  /** 代码库路径（TerminalTool 的沙箱工作目录） */
  codebasePath: string;
  llm: LlmClient;
  /** 笔记存储目录，默认 ./<projectName>_notes（持久化，跨会话保留） */
  notesDir?: string;
  /** 上下文构建配置 */
  contextConfig?: Partial<ContextConfig>;
}

export interface MaintainerStats {
  sessionStart: string;
  commandsExecuted: number;
  notesCreated: number;
  issuesFound: number;
}

/**
 * CodebaseMaintainer：代码库维护助手。
 * 使用工厂方法 create()（NoteTool 需要异步初始化目录与索引）。
 */
export class CodebaseMaintainer {
  private readonly llm: LlmClient;
  private readonly projectName: string;
  private readonly sessionId: string;
  private readonly noteTool: NoteTool;
  private readonly terminalTool: TerminalTool;
  private readonly builder: ContextBuilder;
  private readonly tools: ToolRegistry;
  private history: ChatMessage[] = [];
  private stats: MaintainerStats = {
    sessionStart: new Date().toISOString(),
    commandsExecuted: 0,
    notesCreated: 0,
    issuesFound: 0,
  };

  private constructor(options: CodebaseMaintainerOptions, noteTool: NoteTool) {
    this.llm = options.llm;
    this.projectName = options.projectName;
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, "").replace(/(\d{8})(\d{6})/, "$1_$2");
    this.sessionId = `session_${stamp}`;
    this.noteTool = noteTool;
    this.terminalTool = new TerminalTool({ workspace: options.codebasePath, timeoutMs: 60_000 });
    this.builder = new ContextBuilder(options.contextConfig);
    this.tools = new ToolRegistry().registerAll([
      createTerminalTool(this.terminalTool), // 复用同一实例，cwd 状态一致
      createNoteTool(noteTool), // 复用同一实例，保证 Agent 与本类看到同一份索引
    ]);
  }

  /** 工厂方法：初始化笔记存储（异步） */
  static async create(options: CodebaseMaintainerOptions): Promise<CodebaseMaintainer> {
    const notesDir = options.notesDir ?? `./${options.projectName}_notes`;
    const noteTool = await NoteTool.open(notesDir);
    const m = new CodebaseMaintainer(options, noteTool);
    console.log(`✅ 代码库维护助手已初始化：${options.projectName}`);
    console.log(`📁 代码库目录：${options.codebasePath}`);
    console.log(`📝 笔记目录：${notesDir}`);
    console.log(`🆔 会话 ID：${m.sessionId}\n`);
    return m;
  }

  /** 运行助手：预处理 → 检索笔记 → 构建上下文 → ReAct 执行 → 后处理 */
  async run(userInput: string, mode: MaintainerMode = "auto"): Promise<string> {
    console.log("=".repeat(80));
    console.log(`👤 用户：${userInput}`);
    console.log("=".repeat(80) + "\n");

    // 第一步：按模式预处理，收集即时上下文（TerminalTool 输出）
    const preContext = await this.preprocessByMode(userInput, mode);

    // 第二步：检索相关笔记，转换为 ContextPacket
    const notePackets = await this.retrieveNotePackets(userInput);

    // 第三步：GSSC 流水线构建优化后的上下文
    const context = this.builder.build({
      userQuery: userInput,
      conversationHistory: this.history,
      systemInstructions: this.buildSystemInstructions(mode),
      toolDescriptions: this.tools.list().map((t) => `- ${t.name}：${t.description}`),
      customPackets: [...notePackets, ...preContext],
    });

    // 第四步：ReActAgent 带工具执行
    console.log("🤖 正在思考...\n");
    const agent = new ReActAgent(this.llm, {
      systemPrompt: context.text,
      tools: this.tools,
      maxSteps: 10,
    });
    const result = await agent.run(userInput);

    // 第五步：后处理（按关键词自动创建笔记）
    this.postprocessResponse(userInput, result.answer);

    // 第六步：更新对话历史（保留最近 10 轮）
    this.history.push({ role: "user", content: userInput });
    this.history.push({ role: "assistant", content: result.answer });
    if (this.history.length > 20) this.history = this.history.slice(-20);

    console.log(`🤖 助手：${result.answer}\n`);
    console.log("=".repeat(80) + "\n");
    return result.answer;
  }

  /** 按模式执行预处理（对应原书 _preprocess_by_mode） */
  private async preprocessByMode(userInput: string, mode: MaintainerMode): Promise<ContextPacket[]> {
    const packets: ContextPacket[] = [];
    const now = new Date();

    if (mode === "explore" || mode === "auto") {
      console.log("🔍 探索代码库结构...");
      const structure = await this.terminalTool.run("find . -type f -not -path './node_modules/*' | head -n 20");
      this.stats.commandsExecuted++;
      packets.push({
        content: `[代码库结构]\n${structure}`,
        timestamp: now,
        tokenCount: Math.floor(structure.length / 4),
        relevanceScore: 0.6,
        metadata: { type: "code_structure", source: "terminal" },
      });
    }

    if (mode === "analyze") {
      console.log("📊 分析代码质量...");
      const loc = await this.terminalTool.run("find . -name '*.ts' -not -path './node_modules/*' -exec wc -l {} + | tail -n 1");
      const todos = await this.terminalTool.run("grep -rn 'TODO' --include='*.ts' . | head -n 10");
      this.stats.commandsExecuted += 2;
      packets.push({
        content: `[代码统计]\n${loc}\n\n[待办事项]\n${todos}`,
        timestamp: now,
        tokenCount: Math.floor((loc.length + todos.length) / 4),
        relevanceScore: 0.7,
        metadata: { type: "code_analysis", source: "terminal" },
      });
    }

    if (mode === "plan") {
      console.log("📋 加载任务规划...");
      const taskNotes = await this.noteTool.list({ noteType: "task_state", limit: 3 });
      if (taskNotes.length > 0) {
        const content = taskNotes.map((n) => `- ${n.title}`).join("\n");
        packets.push({
          content: `[当前任务]\n${content}`,
          timestamp: now,
          tokenCount: Math.floor(content.length / 4),
          relevanceScore: 0.8,
          metadata: { type: "task_plan", source: "notes" },
        });
      }
    }

    return packets;
  }

  /** 检索相关笔记：blocker 优先 + 关键词搜索（对应原书 _retrieve_relevant_notes） */
  private async retrieveNotePackets(query: string): Promise<ContextPacket[]> {
    const relevanceMap: Record<string, number> = {
      blocker: 0.9,
      action: 0.8,
      task_state: 0.75,
      conclusion: 0.7,
    };
    try {
      const blockers = await this.noteTool.list({ noteType: "blocker", limit: 2 });
      const searchResults = await this.noteTool.search({ query, limit: 3 });

      const merged = new Map<string, { title: string; type: string; content: string; updatedAt: string }>();
      for (const meta of blockers) {
        const note = await this.noteTool.read(meta.id);
        merged.set(meta.id, {
          title: note.metadata.title,
          type: note.metadata.type,
          content: note.content,
          updatedAt: note.metadata.updatedAt,
        });
      }
      for (const note of searchResults) {
        if (!merged.has(note.metadata.id)) {
          merged.set(note.metadata.id, {
            title: note.metadata.title,
            type: note.metadata.type,
            content: note.content,
            updatedAt: note.metadata.updatedAt,
          });
        }
      }

      return [...merged.values()].slice(0, 3).map((note) => ({
        content: `[笔记：${note.title}]\n类型：${note.type}\n\n${note.content}`,
        timestamp: new Date(note.updatedAt),
        tokenCount: Math.floor(note.content.length / 4),
        relevanceScore: relevanceMap[note.type] ?? 0.6,
        metadata: { type: "note", noteType: note.type },
      }));
    } catch (err) {
      console.error(`[WARNING] 笔记检索失败：${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** 按模式构建系统指令（对应原书 _build_system_instructions） */
  private buildSystemInstructions(mode: MaintainerMode): string {
    const base = `你是 ${this.projectName} 项目的代码库维护助手。

你的核心能力：
1. 使用 terminal 工具探索代码库（ls、cat、grep、find 等只读命令）
2. 使用 note_tool 记录发现和任务
3. 基于历史笔记提供连贯的建议

当前会话 ID：${this.sessionId}`;

    const modeSpecific: Record<MaintainerMode, string> = {
      explore: `
当前模式：探索代码库

你应该：
- 主动使用 terminal 命令了解代码结构
- 识别关键模块和文件
- 记录项目架构到笔记`,
      analyze: `
当前模式：分析代码质量

你应该：
- 查找代码问题（重复、复杂度、TODO 等）
- 评估代码质量
- 将发现的问题记录为 blocker 或 action 笔记`,
      plan: `
当前模式：任务规划

你应该：
- 回顾历史笔记和任务
- 制定下一步行动计划
- 更新任务状态笔记`,
      auto: `
当前模式：自动决策

你应该：
- 根据用户需求灵活选择策略
- 在需要时使用工具
- 保持回答的专业性和实用性`,
    };
    return base + modeSpecific[mode];
  }

  /** 后处理：按关键词自动创建笔记（对应原书 _postprocess_response） */
  private async postprocessResponse(userInput: string, response: string): Promise<void> {
    try {
      if (/问题|bug|错误|阻塞/i.test(response)) {
        await this.noteTool.create({
          title: `发现问题：${userInput.slice(0, 30)}...`,
          content: `## 用户输入\n${userInput}\n\n## 问题分析\n${response.slice(0, 500)}...`,
          noteType: "blocker",
          tags: [this.projectName, "auto_detected", this.sessionId],
        });
        this.stats.notesCreated++;
        this.stats.issuesFound++;
        console.log("📝 已自动创建问题笔记");
      } else if (/计划|下一步|任务|todo/i.test(userInput)) {
        await this.noteTool.create({
          title: `任务规划：${userInput.slice(0, 30)}...`,
          content: `## 讨论\n${userInput}\n\n## 行动计划\n${response.slice(0, 500)}...`,
          noteType: "action",
          tags: [this.projectName, "planning", this.sessionId],
        });
        this.stats.notesCreated++;
        console.log("📝 已自动创建行动计划笔记");
      }
    } catch (err) {
      console.error(`[WARNING] 创建笔记失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── 便捷方法（对应原书） ──────────────────────────────────────────

  /** 探索代码库 */
  explore(target = "."): Promise<string> {
    return this.run(`请探索 ${target} 的代码结构`, "explore");
  }

  /** 分析代码质量 */
  analyze(focus = ""): Promise<string> {
    const query = `请分析代码质量` + (focus ? `，重点关注${focus}` : "");
    return this.run(query, "analyze");
  }

  /** 规划下一步任务 */
  planNextSteps(): Promise<string> {
    return this.run("根据当前进度，规划下一步任务", "plan");
  }

  /** 执行终端命令（绕过 LLM 直接调用） */
  async executeCommand(command: string): Promise<string> {
    this.stats.commandsExecuted++;
    return this.terminalTool.run(command);
  }

  /** 手动创建笔记 */
  async createNote(title: string, content: string, noteType = "general", tags: string[] = []): Promise<string> {
    const meta = await this.noteTool.create({
      title,
      content,
      noteType,
      tags: tags.length > 0 ? tags : [this.projectName],
    });
    this.stats.notesCreated++;
    return meta.id;
  }

  /** 获取统计信息（对应原书 get_stats） */
  async getStats(): Promise<Record<string, unknown>> {
    const duration = (Date.now() - new Date(this.stats.sessionStart).getTime()) / 1000;
    const noteSummary = await this.noteTool.summary();
    return {
      session_info: {
        session_id: this.sessionId,
        project: this.projectName,
        duration_seconds: Math.floor(duration),
      },
      activity: {
        commands_executed: this.stats.commandsExecuted,
        notes_created: this.stats.notesCreated,
        issues_found: this.stats.issuesFound,
      },
      notes: noteSummary,
    };
  }

  /** 生成会话报告（对应原书 generate_report） */
  async generateReport(saveToFile = true): Promise<Record<string, unknown>> {
    const report = await this.getStats();
    if (saveToFile) {
      const reportFile = `maintainer_report_${this.sessionId}.json`;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(reportFile, JSON.stringify(report, null, 2), "utf-8");
      report.report_file = reportFile;
      console.log(`📄 报告已保存：${reportFile}`);
    }
    return report;
  }
}

// ── 三天工作流演示（需要 API key） ───────────────────────────────────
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

  // 演示用代码库（临时目录，只读探索）
  const { mkdtemp, writeFile, mkdir } = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const codebasePath = await mkdtemp(path.join(os.tmpdir(), "hello-agents-ch9-codebase-"));
  await mkdir(path.join(codebasePath, "src"), { recursive: true });
  await writeFile(
    path.join(codebasePath, "src", "data_processor.ts"),
    "// TODO: 补充输入校验\nexport function processData(rows: string[]): number {\n  return rows.length;\n}\n",
    "utf-8",
  );
  await writeFile(
    path.join(codebasePath, "src", "api_client.ts"),
    "// TODO: 统一错误处理\nexport async function get(url: string) {\n  const res = await fetch(url);\n  return res.json();\n}\n",
    "utf-8",
  );

  // 笔记持久化到临时目录（真实的多天工作流请使用固定目录）
  const notesDir = await mkdtemp(path.join(os.tmpdir(), "hello-agents-ch9-maintainer-notes-"));

  console.log("=".repeat(80));
  console.log("CodebaseMaintainer 三天工作流演示");
  console.log("=".repeat(80) + "\n");

  const maintainer = await CodebaseMaintainer.create({
    projectName: "demo_codebase",
    codebasePath,
    llm,
    notesDir,
  });

  // ── 第一天：探索代码库 ──
  console.log("\n########## 第一天：探索代码库（Agent 自主探索） ##########\n");
  await maintainer.explore();
  await maintainer.run("请查看 data_processor.ts 文件，分析其代码设计");

  // ── 第二天：分析代码质量 ──
  console.log("\n########## 第二天：分析代码质量（Agent 自主分析） ##########\n");
  await maintainer.analyze();
  await maintainer.run("请分析 api_client.ts 的代码质量，特别是错误处理部分，给出改进建议");

  // ── 第三天：规划重构任务 ──
  console.log("\n########## 第三天：规划重构任务（Agent 自主规划） ##########\n");
  await maintainer.planNextSteps();
  await maintainer.run(
    "请基于我们的分析，创建一个详细的本周重构计划。" +
    "计划应该包括：目标、具体任务清单、时间安排和风险。" +
    "请使用 note_tool 创建一个 task_state 类型的笔记来记录这个计划。",
  );

  // ── 一周后：检查进度（模拟第二个会话，笔记被保留） ──
  console.log("\n########## 一周后：检查进度（新会话，笔记跨会话延续） ##########\n");
  const maintainer2 = await CodebaseMaintainer.create({
    projectName: "demo_codebase",
    codebasePath,
    llm,
    notesDir, // 同一个笔记目录 → 跨会话状态延续
  });
  await maintainer2.run("我们之前发现了什么代码质量问题？现在应该优先处理哪些？");

  const report = await maintainer2.generateReport();
  console.log("\n📄 会话报告：");
  console.log(JSON.stringify(report, null, 2));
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
