/**
 * 第 14 章：三个角色的 Agent（对应原书 prompts.py + services/{planner,summarizer,reporter}.py）
 *
 *   ClarifierAgent —— 问题澄清专家（chatJSON 结构化输出）
 *   PlannerAgent  —— 研究规划专家（TODO Planner，chatJSON 输出检索计划）
 *   SearcherAgent —— 研究执行专家（Task Summarizer 的强化版：
 *                    核心库 ReActAgent + web_search 工具，自主检索并总结）
 *   WriterAgent   —— 报告撰写专家（整合各任务总结，生成结构化报告）
 *
 * 与原书的关键差异：
 *   - 原书的总结 Agent 不带搜索工具，搜索由 SearchService 中间层完成；
 *     TS 版把检索交给 Searcher（ReAct 循环），服务层只负责结果治理，
 *     两种设计的取舍见 README 14.3.2。
 *   - 原书用正则从自由文本里抠 JSON（_extract_tasks），TS 版用
 *     LlmClient.chatJSON 的结构化输出，但仍保留运行时字段校验——
 *     结构化输出只是「大概率合法」，防御性校验永远不能省。
 */
import { LlmClient, ReActAgent, ToolRegistry } from "../../../src/index.js";
import {
  createWebSearchTool,
  deduplicateSources,
  SearchService,
} from "./search-tools.js";
import type {
  Clarification,
  ResearchTask,
  SearchResult,
  TaskSummary,
} from "./types.js";

// ---------------------------------------------------------------------------
// 提示词（[ROLE:xxx] 标记供 mock 路由，真实模式下只是普通文本）
// ---------------------------------------------------------------------------

export const CLARIFIER_SYSTEM_PROMPT = `[ROLE:clarifier]
你是一个研究澄清专家。用户给出的研究主题往往过于宽泛或模糊，直接检索会得到大量无关信息。
你的任务是把主题改写为边界清晰的研究问题，并列出澄清性子问题，帮助后续规划与检索不跑偏。

要求：
1. refinedTopic：保留用户原意，改写为一句边界清晰的研究问题；
2. questions：把主题拆成 3-5 个关键子问题，覆盖主题的主要方面；
3. 只输出 JSON 对象：{"refinedTopic": "...", "questions": ["...", ...]}`;

export const PLANNER_SYSTEM_PROMPT = `[ROLE:planner]
你是一名研究规划专家，请把研究主题拆解为 3-5 个互补的待办任务（TODO）：
1. 每个任务覆盖主题的一个重要方面，任务之间互补、避免重复；
2. 每个任务有明确意图（intent）与可执行的检索查询（query，可用英文获得更好结果）；
3. 任务之间有逻辑关系（如从基础到应用、从现状到趋势）；
4. 只输出 JSON 对象，不要输出其他文本。

输出格式：
{"tasks": [{"title": "任务标题（简洁）", "intent": "任务意图", "query": "检索关键词"}]}`;

export const SEARCHER_SYSTEM_PROMPT = `[ROLE:searcher]
你是一名研究执行专家。请针对给定的子任务完成检索与总结：
1. 先调用 web_search 工具检索资料（结果带编号 [n]）；
2. 基于检索结果输出 Markdown 总结，不要编造结果之外的内容；
3. 每个观点后用 [n] 标注来源编号；
4. 交叉验证：多个来源说法不一致时，指出分歧并说明更可信的一方；
5. 保留关键数字、日期、名称；若没有任何有效结果，输出「暂无可用信息」。`;

export const WRITER_SYSTEM_PROMPT = `[ROLE:writer]
你是一名专业的分析报告撰写者。请根据输入的各任务总结与统一来源编号表，
生成结构化的研究报告（Markdown）：

1. 标题：研究主题
2. 概述：简述研究主题与报告结构
3. 各子任务详细分析：按任务顺序使用二级标题
4. 核心洞见：提炼 3-5 条最重要的结论
5. 风险与待验证信息：指出潜在问题、冲突或未验证的假设
6. 总结：研究的主要发现

要求：
- 各任务总结中的 [n] 引用指向该任务自己的来源列表；全局部分（概述/核心洞见/总结）
  需要引用时请使用「任务N 来源[n]」的表述；
- 消除重复信息，保留所有引用标记，不要输出参考文献章节（由编排器确定性生成）。`;

// ---------------------------------------------------------------------------
// 运行时校验（对应原书「验证子任务格式」：chatJSON 只保证 JSON 合法，
// 不保证字段齐全，因此必须再做一遍防御性校验）
// ---------------------------------------------------------------------------

function toTask(value: unknown): ResearchTask | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const title = typeof record["title"] === "string" ? record["title"].trim() : "";
  const intent = typeof record["intent"] === "string" ? record["intent"].trim() : "";
  const query = typeof record["query"] === "string" ? record["query"].trim() : "";
  if (!title || !query) return null;
  return { title, intent: intent || "聚焦主题的关键问题", query };
}

/** 当前日期（原书 get_current_date：让规划结合时效性） */
export function getCurrentDate(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Agent 1：问题澄清专家
// ---------------------------------------------------------------------------

export class ClarifierAgent {
  private readonly llm: LlmClient;

  constructor(llm: LlmClient) {
    this.llm = llm;
  }

  async clarify(topic: string): Promise<Clarification> {
    const payload = await this.llm.chatJSON<{
      refinedTopic?: unknown;
      questions?: unknown;
    }>({
      messages: [
        { role: "system", content: CLARIFIER_SYSTEM_PROMPT },
        { role: "user", content: `研究主题：${topic}` },
      ],
      temperature: 0,
    });

    const refinedTopic =
      typeof payload.refinedTopic === "string" && payload.refinedTopic.trim()
        ? payload.refinedTopic.trim()
        : topic;
    const questions = Array.isArray(payload.questions)
      ? payload.questions.filter(
          (q): q is string => typeof q === "string" && q.trim().length > 0,
        )
      : [];
    return {
      refinedTopic,
      questions: questions.length > 0 ? questions : [topic],
    };
  }
}

// ---------------------------------------------------------------------------
// Agent 2：研究规划专家（TODO Planner）
// ---------------------------------------------------------------------------

export class PlannerAgent {
  private readonly llm: LlmClient;

  constructor(llm: LlmClient) {
    this.llm = llm;
  }

  async plan(topic: string, clarification: Clarification): Promise<ResearchTask[]> {
    const userPrompt = [
      `当前日期：${getCurrentDate()}`,
      `研究主题：${topic}`,
      `澄清后的研究问题：${clarification.refinedTopic}`,
      "澄清子问题：",
      ...clarification.questions.map((q, i) => `${i + 1}. ${q}`),
      '请输出 JSON：{"tasks": [...]}',
    ].join("\n");

    const payload = await this.llm.chatJSON<{ tasks?: unknown }>({
      messages: [
        { role: "system", content: PLANNER_SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
      temperature: 0,
    });

    const tasks = Array.isArray(payload.tasks)
      ? payload.tasks.map(toTask).filter((t): t is ResearchTask => t !== null)
      : [];

    // 原书 create_fallback_task：规划失败时退化为单个兜底任务，保证流程不中断
    if (tasks.length === 0) {
      return [
        {
          title: "基础背景梳理",
          intent: "收集主题的核心背景与最新动态",
          query: `${topic} 最新进展`,
        },
      ];
    }
    return tasks;
  }
}

// ---------------------------------------------------------------------------
// Agent 3：研究执行专家（Task Summarizer → Searcher）
// ---------------------------------------------------------------------------

export class SearcherAgent {
  private readonly agent: ReActAgent;
  /** 本任务检索到的来源（通过工具回调收集，任务间互不干扰） */
  private readonly collected: SearchResult[] = [];

  constructor(llm: LlmClient, searchService: SearchService) {
    this.agent = new ReActAgent(llm, {
      systemPrompt: SEARCHER_SYSTEM_PROMPT,
      tools: new ToolRegistry().register(
        createWebSearchTool(searchService, (results) => {
          this.collected.push(...results);
        }),
      ),
      maxSteps: 6,
      temperature: 0,
    });
  }

  async research(topic: string, task: ResearchTask): Promise<TaskSummary> {
    const input = [
      `研究主题：${topic}`,
      `子任务：${task.title}`,
      `任务意图：${task.intent}`,
      `建议检索词：${task.query}`,
      "请先调用 web_search 检索，再基于结果输出带引用标注的 Markdown 总结。",
    ].join("\n");

    const result = await this.agent.run(input);
    const sources = deduplicateSources(this.collected);
    return {
      task,
      summary: result.answer.trim() || "暂无可用信息",
      sources,
    };
  }
}

// ---------------------------------------------------------------------------
// Agent 4：报告撰写专家（Report Writer）
// ---------------------------------------------------------------------------

export class WriterAgent {
  private readonly llm: LlmClient;

  constructor(llm: LlmClient) {
    this.llm = llm;
  }

  /**
   * 生成报告主体。输入里附带「统一来源编号表」（全局去重后的列表），
   * 帮助 Writer 做跨任务交叉验证；参考文献章节由编排器确定性生成，
   * 保证编号与内容严格一致。
   */
  async write(
    topic: string,
    clarification: Clarification,
    summaries: TaskSummary[],
    mergedSources: SearchResult[],
  ): Promise<string> {
    const userPrompt = [
      `研究主题：${topic}`,
      `澄清后的研究问题：${clarification.refinedTopic}`,
      "",
      "各子任务研究成果（总结中的 [n] 指向该任务自己的来源列表）：",
      ...summaries.map((s, i) =>
        [
          `### 任务${i + 1}：${s.task.title}`,
          `意图：${s.task.intent}`,
          `来源列表：`,
          ...s.sources.map((src, j) => `  [${j + 1}] ${src.title} —— ${src.url}`),
          "",
          s.summary,
          "",
        ].join("\n"),
      ),
      "跨任务统一来源编号表（全局去重后，供交叉验证参考）：",
      ...mergedSources.map((src, i) => `[${i + 1}] ${src.title} —— ${src.url}`),
      "",
      "请按系统提示词中的模板生成最终报告。",
    ].join("\n");

    const res = await this.llm.chat({
      messages: [
        { role: "system", content: WRITER_SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.2,
    });
    const body = res.choices[0]?.message.content?.trim();
    if (!body) {
      throw new Error("报告生成失败：LLM 返回了空内容");
    }
    return body;
  }
}
