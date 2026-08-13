/**
 * LLM 层公共类型定义。
 * 遵循 OpenAI Chat Completions 兼容协议，DeepSeek / Qwen / GLM / OpenAI 均可使用。
 */

/** 消息角色 */
export type Role = "system" | "user" | "assistant" | "tool";

/** 聊天消息 */
export interface ChatMessage {
  role: Role;
  content: string;
  /** tool 角色消息必填：对应工具调用的 id */
  tool_call_id?: string;
  /** assistant 消息可携带工具调用 */
  tool_calls?: ToolCall[];
  /** 可选名称，便于区分多个消息来源 */
  name?: string;
}

/** 工具调用（由模型发起） */
export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    /** JSON 字符串形式的参数 */
    arguments: string;
  };
}

/** 聊天补全请求 */
export interface ChatRequest {
  messages: ChatMessage[];
  /** 温度，0-2，越高越随机 */
  temperature?: number;
  /** 最大生成 token 数 */
  maxTokens?: number;
  /** 供模型调用的工具定义（JSON Schema） */
  tools?: ToolDefinition[];
  /** 强制模型必须调用指定工具（按名称） */
  toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } };
  /** JSON 模式：保证输出是合法 JSON（需要模型支持 response_format） */
  responseFormat?: "text" | "json_object";
  /** 停止词 */
  stop?: string[];
}

/** 工具定义（OpenAI function-calling 格式） */
export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** 单次补全选择 */
export interface ChatChoice {
  index: number;
  message: {
    role: "assistant";
    content: string | null;
    tool_calls?: ToolCall[];
  };
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | string | null;
}

/** 用量统计 */
export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

/** 聊天补全响应 */
export interface ChatResponse {
  id: string;
  choices: ChatChoice[];
  usage?: Usage;
  model?: string;
}

/** 流式增量块 */
export interface ChatStreamChunk {
  id?: string;
  model?: string;
  choices: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: "function";
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: Usage;
}

/** 客户端配置 */
export interface LlmConfig {
  /** API 地址，如 https://api.deepseek.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** 模型名，如 deepseek-chat */
  model: string;
  /** 请求超时（毫秒），默认 60s */
  timeoutMs?: number;
  /** 失败重试次数，默认 2 */
  maxRetries?: number;
}

/** LLM 调用错误（带 HTTP 状态码与响应体信息） */
export class LlmError extends Error {
  readonly status?: number;
  readonly responseBody?: string;

  constructor(message: string, status?: number, responseBody?: string) {
    super(message);
    this.name = "LlmError";
    this.status = status;
    this.responseBody = responseBody;
  }
}
