import { describe, it, expect, vi, afterEach } from "vitest";
import {
  LlmClient,
  ReActAgent,
  PlanSolveAgent,
  ReflectionAgent,
  SimpleAgent,
  ToolRegistry,
  calculatorTool,
} from "../src/index.js";

const config = {
  baseUrl: "https://api.example.com/v1",
  apiKey: "test-key",
  model: "test-model",
  maxRetries: 0,
};

function mockResponse(content: string, toolCalls?: unknown[]) {
  return new Response(
    JSON.stringify({
      choices: [
        {
          index: 0,
          message: { role: "assistant", content, tool_calls: toolCalls },
          finish_reason: toolCalls ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    }),
    { status: 200 },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ReActAgent", () => {
  it("模型直接作答时不调用工具", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockResponse("答案是 42")));
    const agent = new ReActAgent(new LlmClient(config), {
      systemPrompt: "你是数学助手",
      tools: new ToolRegistry().register(calculatorTool),
    });
    const result = await agent.run("1+1 等于几？");
    expect(result.answer).toBe("答案是 42");
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.toolCalls).toHaveLength(0);
  });

  it("工具调用→执行→回传→最终答案", async () => {
    const callTool = {
      id: "call_1",
      type: "function",
      function: { name: "calculator", arguments: '{"expression": "2+3"}' },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse("", [callTool]))
      .mockResolvedValueOnce(mockResponse("结果是 5"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new ReActAgent(new LlmClient(config), {
      systemPrompt: "你是数学助手",
      tools: new ToolRegistry().register(calculatorTool),
    });
    const result = await agent.run("计算 2+3");

    expect(result.answer).toBe("结果是 5");
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]?.toolCalls[0]?.function.name).toBe("calculator");

    // 第二轮请求中应包含 tool 角色消息（工具执行结果），且消息序列标准交替
    const secondCall = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(secondCall[1].body as string) as {
      messages: Array<{ role: string; content?: string }>;
    };
    const roles = body.messages.map((m) => m.role);
    expect(roles).toEqual(["system", "user", "assistant", "tool"]);
    const toolMessage = body.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("5");
  });

  it("超过最大轮数抛出错误", async () => {
    const callTool = {
      id: "call_1",
      type: "function",
      function: { name: "calculator", arguments: '{"expression": "2+3"}' },
    };
    vi.stubGlobal(
      "fetch",
      // 每次调用返回新的 Response（Response body 只能消费一次）
      vi.fn().mockImplementation(() => Promise.resolve(mockResponse("", [callTool]))),
    );
    const agent = new ReActAgent(new LlmClient(config), {
      systemPrompt: "你是数学助手",
      tools: new ToolRegistry().register(calculatorTool),
      maxSteps: 2,
    });
    await expect(agent.run("计算")).rejects.toThrow("最大迭代轮数");
  });
});

describe("PlanSolveAgent", () => {
  it("先生成计划再逐步求解", async () => {
    const fetchMock = vi
      .fn()
      // 1. 规划
      .mockResolvedValueOnce(
        mockResponse('{"steps": ["第一步：分析", "第二步：总结"]}'),
      )
      // 2. 求解第 1 步
      .mockResolvedValueOnce(mockResponse("第 1 步完成"))
      // 3. 求解第 2 步
      .mockResolvedValueOnce(mockResponse("第 2 步完成"))
      // 4. 最终汇总
      .mockResolvedValueOnce(mockResponse("最终答案"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new PlanSolveAgent(new LlmClient(config), {
      systemPrompt: "你是任务助手",
    });
    const result = await agent.run("帮我完成任务");

    expect(result.plan).toEqual(["第一步：分析", "第二步：总结"]);
    expect(result.steps).toHaveLength(2);
    expect(result.answer).toBe("最终答案");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("ReflectionAgent", () => {
  it("完成 答题→反思→修订 流程", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse("初版答案"))
      .mockResolvedValueOnce(mockResponse("评审：不够详细"))
      .mockResolvedValueOnce(mockResponse("修订版答案"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new ReflectionAgent(new LlmClient(config), {
      systemPrompt: "你是写作助手",
      reflectRounds: 1,
    });
    const result = await agent.run("写一段介绍");

    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toEqual({ draft: "初版答案", critique: "评审：不够详细" });
    expect(result.answer).toBe("修订版答案");
  });
});

describe("SimpleAgent", () => {
  it("一轮对话直接返回", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockResponse("你好！")));
    const agent = new SimpleAgent(new LlmClient(config), { systemPrompt: "你是助手" });
    const result = await agent.run("你好");
    expect(result.answer).toBe("你好！");
  });
});

describe("ToolRegistry", () => {
  it("执行计算器工具", async () => {
    const registry = new ToolRegistry().register(calculatorTool);
    const result = await registry.call("calculator", '{"expression": "2^3 + sqrt(16)"}');
    expect(result).toContain("12");
  });

  it("非法参数返回错误信息而非抛异常", async () => {
    const registry = new ToolRegistry().register(calculatorTool);
    const result = await registry.call("calculator", "not json");
    expect(result).toContain("Error");
  });

  it("未知工具返回错误信息", async () => {
    const registry = new ToolRegistry();
    const result = await registry.call("nonexistent", "{}");
    expect(result).toContain("未知工具");
  });
});
