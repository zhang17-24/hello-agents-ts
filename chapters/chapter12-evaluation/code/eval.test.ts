/**
 * 第十二章测试（vitest）
 *
 * 覆盖：
 * - 指标计算正确性（成功率 / 平均轮数 / 平均 token / 分组统计）
 * - mock 模式完整评估流程（答对一半的确定性 mock）
 * - 答案归一化与准精确匹配（GAIA 风格）
 * - 简化版函数调用匹配（BFCL 思想）
 * - 规则版 Judge 与 Win Rate
 * - 模板数据生成器（确定性、答案范围、转评测集）
 * - LlmJudge 与真实 Agent 适配（mock fetch 注入）
 *
 * 运行：npx vitest run chapters/chapter12-evaluation
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EvalHarness,
  adaptReActAgent,
  buildHalfRightMockAgent,
  buildPerfectMockAgent,
  computeMetrics,
  matchFunctionCall,
  normalizeAnswer,
  quasiExactMatch,
  type EvalDataset,
  type EvalRecord,
} from "./eval-harness.js";
import { LlmJudge, RuleBasedJudge, ruleBasedWinRate } from "./llm-judge.js";
import { TemplateDataGenerator, toEvalDataset } from "./data-generation.js";
import { formatTable, renderBar, truncate } from "./report.js";
import { LlmClient, ReActAgent, ToolRegistry, calculatorTool } from "../../../src/index.js";

const config = {
  baseUrl: "https://api.example.com/v1",
  apiKey: "test-key",
  model: "test-model",
  maxRetries: 0,
};

function mockResponse(content: string) {
  return new Response(
    JSON.stringify({
      choices: [
        { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200 },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("normalizeAnswer（GAIA 准精确匹配归一化）", () => {
  it("数字：去千分位逗号、货币符号、百分号", () => {
    expect(normalizeAnswer("$1,234.56")).toBe("1234.56");
    expect(normalizeAnswer("50%")).toBe("50");
  });

  it("字符串：转小写、去冠词、去末尾标点、合并空格", () => {
    expect(normalizeAnswer("The United States of America.")).toBe("united states of america");
    expect(normalizeAnswer("  Hello   world! ")).toBe("hello world");
    expect(normalizeAnswer("东方。")).toBe("东方");
  });

  it("列表：逐项归一化并按字典序排序", () => {
    expect(normalizeAnswer("Paris, London, Berlin")).toBe("berlin,london,paris");
  });

  it("准精确匹配", () => {
    expect(quasiExactMatch("1234", "1,234")).toBe(true);
    expect(quasiExactMatch("21", "22")).toBe(false);
    expect(quasiExactMatch("北京", "北京")).toBe(true);
  });
});

describe("matchFunctionCall（BFCL 思想的简化 AST 匹配）", () => {
  it("参数顺序不同 → 匹配", () => {
    expect(
      matchFunctionCall(
        'get_weather(city="Beijing", unit="celsius")',
        'get_weather(unit="celsius", city="Beijing")',
      ),
    ).toBe(true);
  });

  it("等价表达式 → 匹配（2+3 等价于 5）", () => {
    expect(matchFunctionCall("calculate(x=2+3)", "calculate(x=5)")).toBe(true);
  });

  it("函数名错误 → 不匹配", () => {
    expect(
      matchFunctionCall('get_temperature(city="Beijing")', 'get_weather(city="Beijing")'),
    ).toBe(false);
  });

  it("参数值错误 → 不匹配", () => {
    expect(
      matchFunctionCall('get_weather(city="Shanghai")', 'get_weather(city="Beijing")'),
    ).toBe(false);
  });
});

describe("computeMetrics（指标计算正确性）", () => {
  const record = (over: Partial<EvalRecord> & Pick<EvalRecord, "success">): EvalRecord => ({
    itemId: "x",
    question: "q",
    expectedAnswer: "a",
    answer: "a",
    rounds: 1,
    totalTokens: 10,
    durationMs: 5,
    ...over,
  });

  it("成功率 / 平均轮数 / 平均 token", () => {
    const metrics = computeMetrics([
      record({ success: true, rounds: 1, totalTokens: 10, category: "A" }),
      record({ success: false, rounds: 2, totalTokens: 20, category: "A" }),
      record({ success: true, rounds: 3, totalTokens: 30, category: "B" }),
      record({ success: false, rounds: 4, totalTokens: 40, category: "B" }),
    ]);
    expect(metrics.total).toBe(4);
    expect(metrics.successCount).toBe(2);
    expect(metrics.successRate).toBe(0.5);
    expect(metrics.avgRounds).toBe(2.5);
    expect(metrics.avgTokens).toBe(25);
    expect(metrics.byCategory).toHaveLength(2);
    const a = metrics.byCategory.find((c) => c.category === "A");
    expect(a?.successRate).toBe(0.5);
  });

  it("空记录集不产生 NaN", () => {
    const metrics = computeMetrics([]);
    expect(metrics.successRate).toBe(0);
    expect(metrics.avgRounds).toBe(0);
    expect(metrics.byCategory).toHaveLength(0);
  });
});

describe("EvalHarness（mock 模式完整流程）", () => {
  const dataset: EvalDataset = [
    { id: "q1", question: "1+1 等于多少？", expectedAnswer: "2", category: "算术" },
    { id: "q2", question: "中国的首都是哪里？", expectedAnswer: "北京", category: "常识" },
    { id: "q3", question: "2+2 等于多少？", expectedAnswer: "4", category: "算术" },
    { id: "q4", question: "一年有几个月？", expectedAnswer: "12", category: "常识" },
  ];

  it("「答对一半」mock：成功率 50%，偶数下标答对，结果可复现", async () => {
    const harness = new EvalHarness({ datasetName: "test" });
    const agent = buildHalfRightMockAgent(dataset);

    const r1 = await harness.run(dataset, agent);
    const r2 = await harness.run(dataset, agent);

    expect(r1.records).toHaveLength(4);
    expect(r1.metrics.successRate).toBe(0.5);
    expect(r1.records[0]?.success).toBe(true);
    expect(r1.records[1]?.success).toBe(false);
    expect(r1.records[1]?.rounds).toBe(2); // 奇数题多挣扎一轮
    // 确定性：两次运行完全一致
    expect(r2.metrics).toEqual(r1.metrics);
    expect(r2.records).toEqual(r1.records);
  });

  it("「全部答对」mock：含千分位归一化场景，成功率 100%", async () => {
    const datasetWithComma: EvalDataset = [
      { id: "q1", question: "1000 加 234 等于多少？", expectedAnswer: "1,234" },
    ];
    const harness = new EvalHarness();
    const result = await harness.run(datasetWithComma, buildPerfectMockAgent(datasetWithComma));
    expect(result.metrics.successRate).toBe(1);
    expect(result.records[0]?.answer).toBe("1234"); // 格式不同但归一化后判对
  });

  it("自定义 scorer 可注入（如函数调用匹配）", async () => {
    const toolDataset: EvalDataset = [
      {
        id: "t1",
        question: "北京天气如何？",
        expectedAnswer: 'get_weather(city="Beijing", unit="celsius")',
      },
    ];
    const toolAgent = {
      name: "ToolAgent",
      run: async () => ({
        answer: 'get_weather(unit="celsius", city="Beijing")', // 参数顺序不同
        rounds: 1,
        totalTokens: 10,
        durationMs: 1,
      }),
    };
    const harness = new EvalHarness({ scorer: matchFunctionCall });
    const result = await harness.run(toolDataset, toolAgent);
    expect(result.metrics.successRate).toBe(1);
  });
});

describe("RuleBasedJudge（规则版 LLM-as-Judge）", () => {
  const judge = new RuleBasedJudge();

  it("与参考答案一致 → 满分", async () => {
    const scores = await judge.judge({
      question: "3 乘以 7 等于多少？",
      referenceAnswer: "21",
      agentAnswer: "21",
    });
    expect(scores.correctness).toBe(5);
    expect(scores.average).toBe(5);
  });

  it("回答包含参考答案但有额外信息 → 高分非满分", async () => {
    const scores = await judge.judge({
      question: "中国的首都是哪里？",
      referenceAnswer: "北京",
      agentAnswer: "中国的首都是北京，位于华北平原。",
    });
    expect(scores.correctness).toBe(4);
    expect(scores.average).toBeGreaterThan(4);
  });

  it("完全错误 / 空回答 → 低分", async () => {
    const wrong = await judge.judge({
      question: "太阳从哪个方向升起？",
      referenceAnswer: "东方",
      agentAnswer: "西方",
    });
    expect(wrong.correctness).toBeLessThanOrEqual(2);

    const empty = await judge.judge({
      question: "一年有多少个月？",
      referenceAnswer: "12",
      agentAnswer: "",
    });
    expect(empty.correctness).toBe(1);
    expect(empty.clarity).toBe(1);
  });

  it("列表类参考答案按元素覆盖率评完整性", async () => {
    const scores = await judge.judge({
      question: "列出离太阳最近的三颗行星。",
      referenceAnswer: "水星,金星,地球",
      agentAnswer: "水星、金星",
    });
    expect(scores.completeness).toBe(3); // 覆盖 2/3
  });

  it("批量评分聚合：平均分 / 及格率 / 优秀率", async () => {
    const result = await judge.judgeBatch([
      { question: "q", referenceAnswer: "1", agentAnswer: "1" }, // 5 分
      { question: "q", referenceAnswer: "1", agentAnswer: "2" }, // 1 分
    ]);
    expect(result.total).toBe(2);
    expect(result.passRate).toBe(0.5); // 只有一条 >= 3.5
    expect(result.excellentRate).toBe(0.5); // 只有一条 >= 4.5
  });
});

describe("ruleBasedWinRate（规则版胜率）", () => {
  it("候选 A 全对、候选 B 全错 → A 全胜", async () => {
    const result = await ruleBasedWinRate([
      { question: "q", referenceAnswer: "1", candidateA: "1", candidateB: "2" },
      { question: "q", referenceAnswer: "1", candidateA: "1", candidateB: "2" },
    ]);
    expect(result.wins).toBe(2);
    expect(result.winRate).toBe(1);
    expect(result.lossRate).toBe(0);
  });

  it("候选 A、B 质量相同 → 平局", async () => {
    const result = await ruleBasedWinRate([
      { question: "q", referenceAnswer: "1", candidateA: "1", candidateB: "1" },
    ]);
    expect(result.ties).toBe(1);
    expect(result.tieRate).toBe(1);
  });
});

describe("TemplateDataGenerator（本地模板数据生成）", () => {
  it("同一 seed 生成完全相同的题目（可复现）", () => {
    const a = new TemplateDataGenerator({ seed: 42 }).generateBatch(6);
    const b = new TemplateDataGenerator({ seed: 42 }).generateBatch(6);
    expect(a).toEqual(b);
  });

  it("答案全部是 0-999 的整数，主题覆盖六类", () => {
    const items = new TemplateDataGenerator({ seed: 7 }).generateBatch(12);
    expect(items).toHaveLength(12);
    for (const item of items) {
      const n = Number(item.answer);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(999);
      expect(item.problem).not.toBe("");
      expect(item.solution).not.toBe("");
    }
    const topics = new Set(items.map((i) => i.topic));
    expect(topics.size).toBe(6); // 代数/算术/几何/组合/数论/概率
  });

  it("toEvalDataset 转成评测集（问题=题目，参考答案=答案，分类=主题）", () => {
    const items = new TemplateDataGenerator({ seed: 1 }).generateBatch(3);
    const dataset = toEvalDataset(items);
    expect(dataset).toHaveLength(3);
    expect(dataset[0]?.question).toBe(items[0]?.problem);
    expect(dataset[0]?.expectedAnswer).toBe(items[0]?.answer);
    expect(dataset[0]?.category).toBe(items[0]?.topic);
  });
});

describe("LlmJudge（真实 LLM 版，mock fetch 注入）", () => {
  it("解析模型返回的 JSON 评分并计算平均分", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse('{"correctness": 5, "completeness": 4, "clarity": 3, "comments": "很好"}'),
    );
    vi.stubGlobal("fetch", fetchMock);

    const judge = new LlmJudge(new LlmClient(config));
    const scores = await judge.judge({
      question: "1+1 等于多少？",
      referenceAnswer: "2",
      agentAnswer: "2",
    });

    expect(scores.correctness).toBe(5);
    expect(scores.average).toBe(4);
    expect(scores.comments).toBe("很好");

    // 请求中应包含评分量表锚点与三元组内容
    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as { messages: Array<{ content: string }> };
    const system = body.messages[0]?.content ?? "";
    expect(system).toContain("防偏置规则");
    expect(body.messages[1]?.content).toContain("参考答案");
  });
});

describe("adaptReActAgent（真实 Agent 适配，mock fetch 注入）", () => {
  it("记录轮数 / token / 耗时", async () => {
    const fetchMock = vi
      .fn()
      // 第一轮：模型发起工具调用
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: "让我算一下",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: "calculator", arguments: '{"expression": "2+3"}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200 },
        ),
      )
      // 第二轮：给出最终答案
      .mockResolvedValueOnce(mockResponse("结果是 5"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new ReActAgent(new LlmClient(config), {
      systemPrompt: "需要计算时调用 calculator",
      tools: new ToolRegistry().register(calculatorTool),
      maxSteps: 4,
    });
    const adapted = adaptReActAgent("test-agent", agent);
    const output = await adapted.run("2+3 等于多少？");

    expect(output.answer).toBe("结果是 5");
    expect(output.rounds).toBe(2);
    expect(output.totalTokens).toBe(30); // 15 + 15
    expect(output.durationMs).toBeGreaterThanOrEqual(0);
  });
});

describe("report 工具", () => {
  it("formatTable 输出包含表头与边框", () => {
    const table = formatTable(["指标", "数值"], [["成功率", "50.0%"]]);
    expect(table).toContain("指标");
    expect(table).toContain("50.0%");
    expect(table).toContain("+");
  });

  it("renderBar / truncate 基本行为", () => {
    expect(renderBar(0.5, 10)).toBe("█████░░░░░");
    expect(truncate("很长很长很长的问题文本", 8).length).toBeLessThanOrEqual(9);
  });
});
