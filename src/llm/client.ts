/**
 * OpenAI 兼容 LLM 客户端：基于原生 fetch，零运行时依赖。
 *
 * 支持能力：
 * - 普通补全（chat）
 * - 流式补全（chatStream）
 * - JSON 模式（chatJSON，自动解析并校验）
 * - 工具调用（function calling）
 * - 失败自动重试（网络错误 / 429 / 5xx）
 */
import {
  LlmError,
} from "./types.js";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatStreamChunk,
  LlmConfig,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
/** 重试等待基数（毫秒），按指数退避：base * 2^attempt */
const RETRY_BASE_DELAY_MS = 1000;

/** 判断 HTTP 状态码是否值得重试 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LlmClient {
  readonly config: Required<Pick<LlmConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs" | "maxRetries">>;

  constructor(config: LlmConfig) {
    this.config = {
      baseUrl: config.baseUrl.replace(/\/+$/, ""),
      apiKey: config.apiKey,
      model: config.model,
      timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRetries: config.maxRetries ?? DEFAULT_MAX_RETRIES,
    };
  }

  /** 非流式补全，带自动重试 */
  async chat(request: ChatRequest): Promise<ChatResponse> {
    return this.withRetry(() => this.doChat(request));
  }

  /**
   * 流式补全。回调函数逐块收到增量内容，
   * 返回时聚合好的完整响应（content 与 tool_calls 均已拼装）。
   */
  async chatStream(
    request: ChatRequest,
    onChunk?: (delta: string) => void,
  ): Promise<ChatResponse> {
    const payload = this.buildPayload({ ...request, stream: true } as ChatRequest & { stream: boolean });

    const res = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!res.ok || !res.body) {
      throw await this.toLlmError(res);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    const toolCalls: Array<{ index: number; id: string; name: string; arguments: string }> = [];
    let finishReason: string | null = null;
    let id = "";
    let model = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE 协议：事件以空行分隔，逐行解析 "data: {...}"
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") continue;
        let chunk: ChatStreamChunk;
        try {
          chunk = JSON.parse(data) as ChatStreamChunk;
        } catch {
          continue; // 忽略无法解析的行（如注释）
        }
        if (chunk.id) id = chunk.id;
        if (chunk.model) model = chunk.model;
        for (const choice of chunk.choices ?? []) {
          const delta = choice.delta ?? {};
          if (delta.content) {
            content += delta.content;
            onChunk?.(delta.content);
          }
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              let slot = toolCalls.find((t) => t.index === tc.index);
              if (!slot) {
                slot = { index: tc.index, id: "", name: "", arguments: "" };
                toolCalls.push(slot);
              }
              if (tc.id) slot.id = tc.id;
              if (tc.function?.name) slot.name = tc.function.name;
              if (tc.function?.arguments) slot.arguments += tc.function.arguments;
            }
          }
          if (choice.finish_reason) finishReason = choice.finish_reason;
        }
      }
    }

    return {
      id,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: content || null,
            tool_calls:
              toolCalls.length > 0
                ? toolCalls.map((t) => ({
                    id: t.id,
                    type: "function" as const,
                    function: { name: t.name, arguments: t.arguments },
                  }))
                : undefined,
          },
          finish_reason: finishReason,
        },
      ],
    };
  }

  /**
   * JSON 模式补全：请求模型输出合法 JSON 并解析。
   * @throws LlmError 当模型输出不是合法 JSON 时
   */
  async chatJSON<T>(request: ChatRequest): Promise<T> {
    const res = await this.chat({ ...request, responseFormat: "json_object" });
    const text = res.choices[0]?.message.content;
    if (!text) {
      throw new LlmError("模型未返回任何内容");
    }
    try {
      return JSON.parse(stripCodeFence(text)) as T;
    } catch {
      throw new LlmError(`模型输出不是合法 JSON：${text.slice(0, 200)}`);
    }
  }

  private async doChat(request: ChatRequest): Promise<ChatResponse> {
    const payload = this.buildPayload(request);

    const res = await fetch(`${this.config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!res.ok) {
      throw await this.toLlmError(res);
    }
    return (await res.json()) as ChatResponse;
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const retryable =
          err instanceof LlmError
            ? err.status !== undefined && isRetryableStatus(err.status)
            : true; // 网络错误（TypeError 等）一律重试
        if (!retryable || attempt === this.config.maxRetries) {
          throw err;
        }
        await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
      }
    }
    throw lastError;
  }

  private buildPayload(request: ChatRequest): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages,
    };
    if (request.temperature !== undefined) payload.temperature = request.temperature;
    if (request.maxTokens !== undefined) payload.max_tokens = request.maxTokens;
    if (request.tools?.length) payload.tools = request.tools;
    if (request.toolChoice !== undefined) payload.tool_choice = request.toolChoice;
    if (request.stop?.length) payload.stop = request.stop;
    if (request.responseFormat === "json_object") {
      payload.response_format = { type: "json_object" };
    }
    return payload;
  }

  private headers(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.config.apiKey}`,
    };
  }

  private async toLlmError(res: Response): Promise<LlmError> {
    const body = await res.text().catch(() => "");
    let detail = "";
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } };
      detail = parsed.error?.message ?? "";
    } catch {
      // 响应体不是 JSON，保留原始文本
    }
    return new LlmError(
      `LLM API 错误 [${res.status}]${detail ? `：${detail}` : ""}`,
      res.status,
      body.slice(0, 500),
    );
  }
}

/** 剥除模型输出中包裹的 ```json ... ``` 代码块标记 */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? (match[1] ?? trimmed) : trimmed;
}

/** 从环境变量构建配置（.env 由调用方自行加载，本库不依赖 dotenv） */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const baseUrl = env.OPENAI_BASE_URL;
  const apiKey = env.OPENAI_API_KEY;
  const model = env.OPENAI_MODEL;
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "缺少环境变量：请设置 OPENAI_BASE_URL、OPENAI_API_KEY、OPENAI_MODEL（参考 .env.example）",
    );
  }
  return {
    baseUrl,
    apiKey,
    model,
    timeoutMs: env.OPENAI_TIMEOUT_MS ? Number(env.OPENAI_TIMEOUT_MS) : undefined,
  };
}
