/**
 * 第 10 章：MCP 核心 —— JSON-RPC 2.0 消息与工具分发（纯函数，无 I/O）
 *
 * 对应原书 10.2 节（FastMCP 封装）。本文件刻意把「协议处理」与「网络传输」分开：
 *   - handleJsonRpcMessage 是纯函数：输入消息 + 工具集 → 输出响应（或 null 表示通知）；
 *   - mcp-server.ts 只负责 HTTP 收包/回包，不碰业务逻辑。
 * 这样协议逻辑可以脱离真实网络做单元测试（见 mcp.test.ts）。
 */

// ============================================================
// JSON-RPC 2.0 消息类型
// ============================================================

export const JSON_RPC_VERSION = "2.0";

/** 请求：客户端 → 服务器 */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

/** 通知：与请求相同，但没有 id，服务器不响应 */
export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** 成功响应 */
export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number | string | null;
  result: unknown;
}

/** 错误响应 */
export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number | string | null;
  error: JsonRpcError;
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

/** JSON-RPC 2.0 标准错误码 */
export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

export function buildRequest(method: string, params: unknown, id: number | string): JsonRpcRequest {
  return { jsonrpc: "2.0", id, method, params };
}

export function buildSuccess(id: number | string | null, result: unknown): JsonRpcSuccess {
  return { jsonrpc: "2.0", id, result };
}

export function buildError(
  id: number | string | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcFailure {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

export function isRpcError(response: JsonRpcResponse): response is JsonRpcFailure {
  return "error" in response;
}

/** 校验并解析服务器返回的 JSON-RPC 响应（客户端侧类型守卫） */
export function parseJsonRpcResponse(raw: unknown): JsonRpcResponse {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("响应不是 JSON 对象");
  }
  const obj = raw as Record<string, unknown>;
  if (obj["jsonrpc"] !== "2.0") {
    throw new Error('响应缺少 jsonrpc: "2.0" 字段');
  }
  const id = typeof obj["id"] === "number" || typeof obj["id"] === "string" ? obj["id"] : null;
  if ("error" in obj && obj["error"] !== undefined) {
    const err = asRecord(obj["error"]);
    if (!err || typeof err["code"] !== "number" || typeof err["message"] !== "string") {
      throw new Error("响应 error 字段格式错误");
    }
    return { jsonrpc: "2.0", id, error: { code: err["code"], message: err["message"] } };
  }
  return { jsonrpc: "2.0", id, result: obj["result"] };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// ============================================================
// 安全表达式求值（calculator 工具的实现）
// ============================================================

type CalcToken = { type: "num"; value: number } | { type: "op"; value: string };

function tokenize(expression: string): CalcToken[] {
  const tokens: CalcToken[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i]!;
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      let j = i;
      while (j < expression.length && ((expression[j]! >= "0" && expression[j]! <= "9") || expression[j] === ".")) {
        j++;
      }
      const value = Number(expression.slice(i, j));
      if (Number.isNaN(value)) {
        throw new Error(`非法数字: "${expression.slice(i, j)}"`);
      }
      tokens.push({ type: "num", value });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "(" || ch === ")") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    throw new Error(`非法字符: "${ch}"（只支持数字、+ - * / 与括号）`);
  }
  return tokens;
}

/** 递归下降解析器 */
class CalcParser {
  private pos = 0;

  constructor(private readonly tokens: CalcToken[]) {}

  parse(): number {
    if (this.tokens.length === 0) {
      throw new Error("空表达式");
    }
    const value = this.parseAddSub();
    if (this.pos !== this.tokens.length) {
      throw new Error("表达式解析失败：存在无法解析的内容");
    }
    return value;
  }

  private peek(): CalcToken | undefined {
    return this.tokens[this.pos];
  }

  private next(): CalcToken | undefined {
    const token = this.tokens[this.pos];
    this.pos++;
    return token;
  }

  private parseAddSub(): number {
    let value = this.parseMulDiv();
    for (;;) {
      const token = this.peek();
      if (token?.type === "op" && (token.value === "+" || token.value === "-")) {
        this.next();
        const rhs = this.parseMulDiv();
        value = token.value === "+" ? value + rhs : value - rhs;
      } else {
        return value;
      }
    }
  }

  private parseMulDiv(): number {
    let value = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (token?.type === "op" && (token.value === "*" || token.value === "/")) {
        this.next();
        const rhs = this.parseUnary();
        if (token.value === "/") {
          if (rhs === 0) {
            throw new Error("除数不能为 0");
          }
          value = value / rhs;
        } else {
          value = value * rhs;
        }
      } else {
        return value;
      }
    }
  }

  private parseUnary(): number {
    const token = this.peek();
    if (token?.type === "op" && token.value === "-") {
      this.next();
      return -this.parseUnary();
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const token = this.next();
    if (!token) {
      throw new Error("表达式不完整");
    }
    if (token.type === "num") {
      return token.value;
    }
    if (token.type === "op" && token.value === "(") {
      const value = this.parseAddSub();
      const close = this.next();
      if (!close || close.type !== "op" || close.value !== ")") {
        throw new Error("缺少右括号 )");
      }
      return value;
    }
    throw new Error(`意外的符号: ${token.value}`);
  }
}

/**
 * 安全表达式求值：词法分析 + 递归下降，只支持数字、+ - * / ( ) 与空白。
 * 绝不使用 eval / new Function（原书 08_CustomA2AAgent.py 直接 eval，存在注入风险，
 * TS 版替换为确定性解析器——LLM 不擅长算术，把计算交给确定性代码）。
 */
export function evaluateExpression(expression: string): number {
  return new CalcParser(tokenize(expression)).parse();
}

// ============================================================
// 工具定义与分发
// ============================================================

/** MCP 工具定义（对应原书 list_tools 返回的 inputSchema） */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/** 工具调用结果（MCP 标准 content 结构） */
export interface ToolCallContent {
  type: "text";
  text: string;
}

export interface ToolCallResult {
  content: ToolCallContent[];
  isError?: boolean;
}

/** initialize 方法的返回结构 */
export interface InitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: { name: string; version: string };
}

interface McpTool {
  definition: McpToolDefinition;
  execute: (args: Record<string, unknown>) => unknown;
}

/**
 * MCP 工具集：与核心库 ToolRegistry 同构的「进程内」注册表。
 * 两者的差别见 README 10.1.2：MCP 负责跨进程调用，框架负责进程内编排。
 */
export class McpToolset {
  private readonly tools = new Map<string, McpTool>();

  register(tool: McpTool): this {
    if (this.tools.has(tool.definition.name)) {
      throw new Error(`工具重名：${tool.definition.name}`);
    }
    this.tools.set(tool.definition.name, tool);
    return this;
  }

  definitions(): McpToolDefinition[] {
    return [...this.tools.values()].map((t) => t.definition);
  }

  /**
   * 执行工具。永不抛异常：错误以 content + isError 返回——
   * 这样 LLM 能「读到」错误文本并自行纠正（换个参数重试），
   * 与第 4 章 ToolRegistry.call 的设计一脉相承。
   */
  call(name: string, args: Record<string, unknown>): ToolCallResult {
    const tool = this.tools.get(name);
    if (!tool) {
      const available = [...this.tools.keys()].join(", ");
      return {
        content: [{ type: "text", text: `Error: 未知工具 "${name}"，可用工具：${available}` }],
        isError: true,
      };
    }
    try {
      const result = tool.execute(args);
      const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
      return { content: [{ type: "text", text }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
    }
  }
}

/** 内置演示工具集：calculator（计算器）+ get_time（时间查询） */
export function buildDefaultToolset(): McpToolset {
  const toolset = new McpToolset();

  toolset.register({
    definition: {
      name: "calculator",
      description: "安全计算数学表达式，支持 + - * / 与括号，如 25*16+8/2。LLM 不擅长精确算术，交给确定性代码。",
      inputSchema: {
        type: "object",
        properties: {
          expression: { type: "string", description: "数学表达式，如 (2+3)*4" },
        },
        required: ["expression"],
      },
    },
    execute(args) {
      const expression = args["expression"];
      if (typeof expression !== "string") {
        throw new Error("参数 expression 必须是字符串");
      }
      return evaluateExpression(expression);
    },
  });

  toolset.register({
    definition: {
      name: "get_time",
      description: "获取当前时间，可指定 IANA 时区（如 Asia/Shanghai），默认本地时区。",
      inputSchema: {
        type: "object",
        properties: {
          timezone: { type: "string", description: "IANA 时区名，如 Asia/Shanghai，缺省为本地时区" },
        },
      },
    },
    execute(args) {
      const tz = args["timezone"];
      const timezone = typeof tz === "string" ? tz : undefined;
      const now = new Date();
      const formatted = new Intl.DateTimeFormat("zh-CN", {
        timeZone: timezone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      return {
        timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        iso: now.toISOString(),
        formatted,
      };
    },
  });

  return toolset;
}

// ============================================================
// JSON-RPC 路由器：MCP Server 的消息处理核心（纯函数）
// ============================================================

/**
 * 处理一条 JSON-RPC 消息。
 * @returns 响应；若消息是通知（无 id）则返回 null，表示无需响应。
 */
export function handleJsonRpcMessage(raw: unknown, toolset: McpToolset): JsonRpcResponse | null {
  if (Array.isArray(raw)) {
    return buildError(null, ErrorCode.InvalidRequest, "教学版不支持批量请求");
  }
  const obj = asRecord(raw);
  if (!obj) {
    return buildError(null, ErrorCode.InvalidRequest, "无效的 JSON-RPC 消息");
  }
  if (obj["jsonrpc"] !== "2.0") {
    return buildError(null, ErrorCode.InvalidRequest, '缺少 jsonrpc: "2.0" 字段');
  }
  const method = obj["method"];
  if (typeof method !== "string") {
    return buildError(null, ErrorCode.InvalidRequest, "method 必须是字符串");
  }
  const id = obj["id"];
  const isNotification = id === undefined;
  const requestId = typeof id === "number" || typeof id === "string" ? id : null;

  let response: JsonRpcResponse | null;
  switch (method) {
    case "initialize": {
      const result: InitializeResult = {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "hello-agents-mcp-server", version: "1.0.0" },
      };
      response = buildSuccess(requestId, result);
      break;
    }
    case "tools/list": {
      response = buildSuccess(requestId, { tools: toolset.definitions() });
      break;
    }
    case "tools/call": {
      const params = asRecord(obj["params"]);
      const name = params?.["name"];
      if (!params || typeof name !== "string") {
        response = buildError(requestId, ErrorCode.InvalidParams, "params 必须包含字符串类型的 name");
        break;
      }
      const args = asRecord(params["arguments"]) ?? {};
      // 注意：工具执行错误不返回 JSON-RPC error，而是 content + isError（见 McpToolset.call）
      response = buildSuccess(requestId, toolset.call(name, args));
      break;
    }
    case "ping": {
      response = buildSuccess(requestId, {});
      break;
    }
    default: {
      response = buildError(requestId, ErrorCode.MethodNotFound, `未知方法: ${method}`);
    }
  }
  return isNotification ? null : response;
}
