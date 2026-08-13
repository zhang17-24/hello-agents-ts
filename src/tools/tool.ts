/**
 * 工具系统：Agent 通过工具获得"手和脚"。
 *
 * 一个工具 = 名称 + 描述 + JSON Schema 参数 + 执行函数。
 * 工具描述直接决定模型能否正确调用，是 Agent 质量的关键。
 */
import type { ToolDefinition } from "../llm/types.js";

/** 工具执行上下文（预留：后续可注入日志、沙箱等能力） */
export interface ToolContext {
  /** 当前会话 id，用于日志关联 */
  sessionId?: string;
}

/** 工具接口：所有工具必须实现 */
export interface Tool<TArgs extends Record<string, unknown> = Record<string, unknown>, TResult = unknown> {
  /** 工具名称（模型调用时使用，建议 snake_case） */
  name: string;
  /** 工具描述：说明功能、适用场景、参数含义。越清晰，模型调用越准 */
  description: string;
  /** JSON Schema 参数定义（OpenAI function-calling 格式） */
  parameters: Record<string, unknown>;
  /** 执行函数 */
  execute(args: TArgs, ctx?: ToolContext): Promise<TResult> | TResult;
}

/** 工具执行错误 */
export class ToolError extends Error {
  readonly toolName: string;

  constructor(toolName: string, message: string) {
    super(`工具 ${toolName} 执行失败：${message}`);
    this.name = "ToolError";
    this.toolName = toolName;
  }
}

/** 将 Tool 转换为模型可识别的 ToolDefinition */
export function toToolDefinition(tool: Tool): ToolDefinition {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

/** 工具注册表：管理工具集合与分发执行 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`工具重名：${tool.name}`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  registerAll(tools: Tool[]): this {
    for (const tool of tools) this.register(tool);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  /** 所有工具的模型可识别定义 */
  definitions(): ToolDefinition[] {
    return this.list().map(toToolDefinition);
  }

  /**
   * 执行工具调用。
   * @param name 工具名
   * @param rawArgs JSON 字符串参数（模型原始输出）
   * @returns 工具执行结果的字符串表示（直接作为 tool 消息内容回传给模型）
   */
  async call(name: string, rawArgs: string, ctx?: ToolContext): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) {
      return `Error: 未知工具 "${name}"，可用工具：${this.list()
        .map((t) => t.name)
        .join(", ")}`;
    }
    let args: Record<string, unknown>;
    try {
      args = rawArgs.trim() === "" ? {} : (JSON.parse(rawArgs) as Record<string, unknown>);
    } catch {
      return `Error: 参数不是合法 JSON：${rawArgs.slice(0, 200)}`;
    }
    try {
      const result = await tool.execute(args, ctx);
      return typeof result === "string" ? result : JSON.stringify(result);
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}
