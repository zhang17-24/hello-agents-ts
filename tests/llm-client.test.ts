import { describe, it, expect, vi, afterEach } from "vitest";
import { LlmClient, LlmError, stripCodeFence } from "../src/index.js";

const config = {
  baseUrl: "https://api.example.com/v1",
  apiKey: "test-key",
  model: "test-model",
  maxRetries: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LlmClient.chat", () => {
  it("发送正确格式的请求并解析响应", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          choices: [{ index: 0, message: { role: "assistant", content: "你好" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new LlmClient(config);
    const res = await client.chat({ messages: [{ role: "user", content: "hi" }] });

    expect(res.choices[0]?.message.content).toBe("你好");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.model).toBe("test-model");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
  });

  it("429 时自动重试并最终成功", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new LlmClient({ ...config, maxRetries: 2 });
    const res = await client.chat({ messages: [] });
    expect(res.choices[0]?.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("4xx 错误抛出 LlmError 且不重试", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new LlmClient(config);
    await expect(client.chat({ messages: [] })).rejects.toThrow(LlmError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("LlmClient.chatStream", () => {
  it("正确聚合 SSE 增量块", async () => {
    const sse = [
      `data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","content":"你"},"finish_reason":null}]}\n\n`,
      `data: {"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}\n\n`,
      `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n`,
      `data: [DONE]\n\n`,
    ].join("");
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of sse) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));

    const client = new LlmClient(config);
    const chunks: string[] = [];
    const res = await client.chatStream({ messages: [] }, (d) => chunks.push(d));

    expect(res.choices[0]?.message.content).toBe("你好");
    expect(chunks).toEqual(["你", "好"]);
  });
});

describe("LlmClient.chatJSON", () => {
  it("解析带代码块标记的 JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: '```json\n{"steps": ["a", "b"]}\n```' },
                finish_reason: "stop",
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const client = new LlmClient(config);
    const result = await client.chatJSON<{ steps: string[] }>({ messages: [] });
    expect(result.steps).toEqual(["a", "b"]);
  });

  it("非法 JSON 抛出 LlmError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ index: 0, message: { role: "assistant", content: "不是 JSON" }, finish_reason: "stop" }],
          }),
          { status: 200 },
        ),
      ),
    );
    const client = new LlmClient(config);
    await expect(client.chatJSON({ messages: [] })).rejects.toThrow(LlmError);
  });
});

describe("stripCodeFence", () => {
  it("剥除 ```json 包裹", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('{"a":1}')).toBe('{"a":1}');
  });
});
