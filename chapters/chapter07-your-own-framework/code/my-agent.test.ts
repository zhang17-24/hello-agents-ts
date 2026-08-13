/**
 * 第 7 章：自定义组件测试（对应原书 test_*.py）
 *
 * 用 vitest + mock fetch 验证本章组件：
 *   - myCalculatorTool 的安全求值
 *   - MySimpleAgent 的工具调用循环与多轮记忆
 *
 * 运行：npx vitest run chapters/chapter07-your-own-framework
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { LlmClient, ToolRegistry } from "../../../src/index.js";
import { myCalculatorTool } from "./my-calculator-tool.js";
import { MySimpleAgent } from "./my-simple-agent.js";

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
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    }),
    { status: 200 },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("myCalculatorTool", () => {
  const registry = new ToolRegistry().register(myCalculatorTool);

  it("四则运算与幂", async () => {
    expect(await registry.call("my_calculator", '{"expression": "2 + 3 * 4"}')).toBe("14");
    expect(await registry.call("my_calculator", '{"expression": "2^3 + sqrt(16)"}')).toBe("12");
  });

  it("拒绝非法字符（防注入）", async () => {
    const result = await registry.call("my_calculator", '{"expression": "process.exit()"}');
    expect(result).toContain("Error");
  });

  it("空表达式报错", async () => {
    const result = await registry.call("my_calculator", '{"expression": ""}');
    expect(result).toContain("Error");
  });
});

describe("MySimpleAgent", () => {
  it("解析 [TOOL_CALL:...] 语法并执行工具", async () => {
    const fetchMock = vi
      .fn()
      // 第一轮：模型发起工具调用
      .mockResolvedValueOnce(mockResponse("让我计算一下。[TOOL_CALL:my_calculator:2+3]"))
      // 第二轮：基于工具结果给出最终回答
      .mockResolvedValueOnce(mockResponse("计算结果为 5。"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new MySimpleAgent(new LlmClient(config), {
      name: "test",
      tools: new ToolRegistry().register(myCalculatorTool),
    });
    const answer = await agent.run("2+3 等于几？");

    expect(answer).toBe("计算结果为 5。");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 第二轮请求的消息中应包含工具执行结果（注意区别于系统提示词里的说明文字）
    const secondCall = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(secondCall[1].body as string) as {
      messages: Array<{ role: string; content: string }>;
    };
    const injected = body.messages.find((m) => m.content.includes("[结果1]"));
    expect(injected?.content).toContain("5");
  });

  it("多轮对话历史被保留（记忆）", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse("答案是 42"))
      .mockResolvedValueOnce(mockResponse("你刚才问的是 1+1"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new MySimpleAgent(new LlmClient(config), {
      name: "test",
      tools: new ToolRegistry().register(myCalculatorTool),
    });
    await agent.run("1+1 等于几？");
    await agent.run("我刚才问了什么？");

    // 第二轮请求应包含第一轮的 user/assistant 消息
    const secondCall = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(secondCall[1].body as string) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages.some((m) => m.role === "user" && m.content === "1+1 等于几？")).toBe(true);
    expect(body.messages.some((m) => m.role === "assistant" && m.content === "答案是 42")).toBe(true);
  });

  it("禁用工具调用时直接对话", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockResponse("你好！"));
    vi.stubGlobal("fetch", fetchMock);

    const agent = new MySimpleAgent(new LlmClient(config), {
      name: "test",
      tools: new ToolRegistry().register(myCalculatorTool),
      enableToolCalling: false,
    });
    const answer = await agent.run("你好");

    expect(answer).toBe("你好！");
    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as { messages: Array<{ content: string }> };
    const system = body.messages[0];
    expect(system?.content).not.toContain("TOOL_CALL");
  });
});
