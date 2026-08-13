/**
 * 第 14 章测试：编排器全流程（mock）+ 检索结果治理纯函数
 *
 * 运行：npx vitest run chapters/chapter14-deep-research
 *
 * 测试策略：全部用例不依赖网络与真实 LLM——
 *   - MockLlmClient 继承核心库 LlmClient 并重写 chat/chatJSON，
 *     走的是 ReActAgent 的真实工具调用循环；
 *   - mockSearchProvider 用 vi.fn 包一层，断言每个子任务恰好触发一次搜索。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClarifierAgent, PlannerAgent } from "./agents.js";
import { MockLlmClient, mockSearchProvider, MOCK_SEARCH_RESULTS } from "./mock-llm.js";
import {
  buildReferencesSection,
  DeepResearchOrchestrator,
} from "./orchestrator.js";
import {
  deduplicateSources,
  formatSearchResults,
  limitSourceTokens,
  mergeAndDeduplicateSources,
  SearchService,
} from "./search-tools.js";
import type { ResearchTask, SearchResult } from "./types.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeSource(url: string, snippet = "摘要"): SearchResult {
  return { title: `标题 ${url}`, url, snippet };
}

// ---------------------------------------------------------------------------
// 检索结果治理纯函数
// ---------------------------------------------------------------------------

describe("deduplicateSources（对应原书 deduplicate_sources）", () => {
  it("按 URL 去重并保留首次出现顺序", () => {
    const sources = [
      makeSource("https://a.com"),
      makeSource("https://b.com"),
      makeSource("https://a.com"),
      makeSource("https://c.com"),
    ];
    const unique = deduplicateSources(sources);
    expect(unique.map((s) => s.url)).toEqual([
      "https://a.com",
      "https://b.com",
      "https://c.com",
    ]);
  });

  it("跳过空 URL 且不修改入参数组", () => {
    const sources = [makeSource(""), makeSource("https://a.com")];
    const unique = deduplicateSources(sources);
    expect(unique).toHaveLength(1);
    expect(sources).toHaveLength(2);
  });
});

describe("limitSourceTokens（对应原书 limit_source_tokens，1 token ≈ 4 字符）", () => {
  it("超长摘要截断并追加省略号", () => {
    const sources = [makeSource("https://a.com", "x".repeat(100))];
    const limited = limitSourceTokens(sources, 10); // 上限 40 字符
    expect(limited[0]?.snippet).toBe(`${"x".repeat(40)}...`);
  });

  it("短摘要原样保留且返回新对象", () => {
    const sources = [makeSource("https://a.com", "短摘要")];
    const limited = limitSourceTokens(sources, 10);
    expect(limited[0]?.snippet).toBe("短摘要");
    expect(limited[0]).not.toBe(sources[0]);
  });
});

describe("mergeAndDeduplicateSources（跨任务综合去重）", () => {
  it("合并多组来源并全局去重", () => {
    const merged = mergeAndDeduplicateSources([
      [makeSource("https://a.com"), makeSource("https://b.com")],
      [makeSource("https://b.com"), makeSource("https://c.com")],
    ]);
    expect(merged.map((s) => s.url)).toEqual(["https://a.com", "https://b.com", "https://c.com"]);
  });

  it("空输入返回空数组", () => {
    expect(mergeAndDeduplicateSources([])).toEqual([]);
  });
});

describe("formatSearchResults", () => {
  it("输出带编号的结果列表供 [n] 引用", () => {
    const text = formatSearchResults([
      makeSource("https://a.com", "摘要A"),
      makeSource("https://b.com", "摘要B"),
    ]);
    expect(text).toContain("[1] 标题 https://a.com");
    expect(text).toContain("URL: https://b.com");
  });

  it("无结果时给出提示", () => {
    expect(formatSearchResults([])).toBe("没有找到相关结果。");
  });
});

// ---------------------------------------------------------------------------
// 规划器兜底与运行时校验
// ---------------------------------------------------------------------------

/** 可定制 chatJSON 返回值的 mock，用于校验防御性逻辑 */
class StubJsonMock extends MockLlmClient {
  private readonly payload: unknown;

  constructor(payload: unknown) {
    super();
    this.payload = payload;
  }

  override async chatJSON<T>(): Promise<T> {
    return this.payload as T;
  }
}

describe("PlannerAgent", () => {
  it("规划失败时退化为单个兜底任务（对应原书 create_fallback_task）", async () => {
    const planner = new PlannerAgent(new StubJsonMock({ tasks: [] }));
    const plan = await planner.plan("某个主题", {
      refinedTopic: "某个主题",
      questions: ["q1"],
    });
    expect(plan).toHaveLength(1);
    expect(plan[0]?.title).toBe("基础背景梳理");
    expect(plan[0]?.query).toContain("某个主题");
  });

  it("过滤缺少必需字段的任务", async () => {
    const planner = new PlannerAgent(
      new StubJsonMock({
        tasks: [
          { title: "合法任务", intent: "意图", query: "query" },
          { title: "缺 query" },
          "不是对象",
        ],
      }),
    );
    const plan = await planner.plan("主题", {
      refinedTopic: "主题",
      questions: [],
    });
    expect(plan).toHaveLength(1);
    expect(plan[0]?.title).toBe("合法任务");
  });
});

describe("ClarifierAgent", () => {
  it("LLM 返回非法结构时回退为原始主题", async () => {
    const clarifier = new ClarifierAgent(new StubJsonMock({ refinedTopic: 42 }));
    const result = await clarifier.clarify("原始主题");
    expect(result.refinedTopic).toBe("原始主题");
    expect(result.questions).toEqual(["原始主题"]);
  });
});

// ---------------------------------------------------------------------------
// 编排器全流程（mock 实跑）
// ---------------------------------------------------------------------------

describe("DeepResearchOrchestrator 全流程（mock）", () => {
  const TOPIC = "Datawhale 是一个什么样的组织？";

  it("完整走通 澄清→计划→并行检索→去重→报告 并输出带引用的报告", async () => {
    const provider = vi.fn(mockSearchProvider);
    const progress: string[] = [];
    const orchestrator = new DeepResearchOrchestrator(
      new MockLlmClient(),
      new SearchService(provider),
      { onProgress: (m) => progress.push(m) },
    );

    const outcome = await orchestrator.research(TOPIC);

    // 澄清：子问题已生成
    expect(outcome.clarification.questions.length).toBeGreaterThanOrEqual(3);

    // 计划：4 个 TODO
    expect(outcome.plan).toHaveLength(4);
    expect(outcome.plan[0]?.title).toBe("基本概念与背景");

    // 并行检索：每个子任务恰好一次搜索（4 次），每个任务都有总结与来源
    expect(provider).toHaveBeenCalledTimes(4);
    expect(outcome.summaries).toHaveLength(4);
    for (const s of outcome.summaries) {
      expect(s.summary).toContain("[1]"); // 总结带引用标记
      expect(s.sources.length).toBeGreaterThan(0);
    }

    // 综合去重：合并后的唯一来源少于各任务收集总数
    const totalCollected = outcome.summaries.reduce((n, s) => n + s.sources.length, 0);
    expect(outcome.sources.length).toBeLessThan(totalCollected);
    expect(outcome.sources.length).toBeLessThanOrEqual(MOCK_SEARCH_RESULTS.length);

    // 报告：标题、章节、核心洞见与确定性生成的参考文献
    expect(outcome.report).toContain(`# ${TOPIC}`);
    expect(outcome.report).toContain("## 概述");
    expect(outcome.report).toContain("## 1. 基本概念与背景");
    expect(outcome.report).toContain("## 核心洞见");
    expect(outcome.report).toContain("## 参考文献");
    expect(outcome.report).toContain("### 任务 1：基本概念与背景");
    expect(outcome.report).toContain("https://github.com/datawhalechina");

    // 进度回调覆盖五个阶段
    const phaseCount = progress.filter((m) => m.includes("阶段")).length;
    expect(phaseCount).toBe(5);
  });

  it("搜索失败时降级为空来源，流程不中断（原书错误降级语义）", async () => {
    const failingProvider = vi.fn(async (): Promise<SearchResult[]> => {
      throw new Error("网络不可用");
    });
    const orchestrator = new DeepResearchOrchestrator(
      new MockLlmClient(),
      new SearchService(failingProvider),
    );

    const outcome = await orchestrator.research(TOPIC);
    expect(outcome.summaries).toHaveLength(4);
    for (const s of outcome.summaries) {
      expect(s.sources).toEqual([]);
    }
    // 参考文献章节标注「无来源」，报告依然生成
    expect(outcome.report).toContain("（无来源）");
    expect(outcome.report).toContain("## 参考文献");
  });
});

describe("buildReferencesSection（确定性参考文献）", () => {
  it("按任务分组列出编号来源", () => {
    const task: ResearchTask = { title: "任务甲", intent: "意图", query: "q" };
    const section = buildReferencesSection([
      {
        task,
        summary: "总结 [1]",
        sources: [makeSource("https://a.com"), makeSource("https://b.com")],
      },
    ]);
    expect(section).toContain("## 参考文献");
    expect(section).toContain("### 任务 1：任务甲");
    expect(section).toContain("1. 标题 https://a.com —— https://a.com");
    expect(section).toContain("2. 标题 https://b.com —— https://b.com");
  });

  it("无来源的任务标注（无来源）", () => {
    const task: ResearchTask = { title: "任务乙", intent: "意图", query: "q" };
    const section = buildReferencesSection([
      { task, summary: "暂无可用信息", sources: [] },
    ]);
    expect(section).toContain("（无来源）");
  });
});
