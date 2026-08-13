/**
 * 第 10 章测试：JSON-RPC 消息格式与工具调用分发（纯函数，不依赖真实网络）
 *
 * MCP Server 的消息处理核心（handleJsonRpcMessage）是纯函数，
 * 因此协议逻辑可以在不启动 HTTP 服务的情况下完整测试。
 *
 * 运行：npx vitest run chapters/chapter10-agent-protocols
 */
import { describe, expect, it } from "vitest";
import {
  buildDefaultToolset,
  buildError,
  buildRequest,
  buildSuccess,
  ErrorCode,
  evaluateExpression,
  handleJsonRpcMessage,
  isRpcError,
  parseJsonRpcResponse,
  type InitializeResult,
  type JsonRpcFailure,
  type JsonRpcResponse,
  type JsonRpcSuccess,
  type McpToolDefinition,
  type ToolCallResult,
} from "./mcp-core.js";

const toolset = buildDefaultToolset();

/** 发送消息并断言返回的是响应（而非通知的 null） */
function respond(message: unknown): JsonRpcResponse {
  const response = handleJsonRpcMessage(message, toolset);
  if (response === null) {
    throw new Error("预期返回响应，实际被当作通知");
  }
  return response;
}

function successOf(response: JsonRpcResponse): unknown {
  if (isRpcError(response)) {
    throw new Error(`预期成功响应，实际是错误: ${response.error.message}`);
  }
  return (response as JsonRpcSuccess).result;
}

describe("JSON-RPC 2.0 消息格式", () => {
  it("buildRequest 生成合法请求", () => {
    expect(buildRequest("tools/list", undefined, 1)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(buildRequest("tools/call", { name: "calculator" }, "req-1")).toEqual({
      jsonrpc: "2.0",
      id: "req-1",
      method: "tools/call",
      params: { name: "calculator" },
    });
  });

  it("buildSuccess / buildError 生成合法响应", () => {
    expect(buildSuccess(1, { ok: true })).toEqual({ jsonrpc: "2.0", id: 1, result: { ok: true } });
    const error = buildError(2, ErrorCode.MethodNotFound, "未知方法");
    expect(error.jsonrpc).toBe("2.0");
    expect(error.error).toEqual({ code: -32601, message: "未知方法" });
  });

  it("parseJsonRpcResponse 校验成功与错误响应", () => {
    const success = parseJsonRpcResponse(JSON.parse('{"jsonrpc":"2.0","id":3,"result":{"tools":[]}}'));
    expect(isRpcError(success)).toBe(false);
    expect(success.id).toBe(3);

    const failure = parseJsonRpcResponse(
      JSON.parse('{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"未知方法"}}'),
    );
    expect(isRpcError(failure)).toBe(true);
    expect((failure as JsonRpcFailure).error.code).toBe(-32601);

    expect(() => parseJsonRpcResponse(JSON.parse('{"foo":1}'))).toThrow('jsonrpc');
    expect(() => parseJsonRpcResponse("not json")).toThrow();
  });

  it("通知（无 id）执行但不返回响应", () => {
    expect(handleJsonRpcMessage({ jsonrpc: "2.0", method: "ping" }, toolset)).toBeNull();
  });
});

describe("handleJsonRpcMessage 方法分发", () => {
  it("initialize 返回协议版本与服务器信息", () => {
    const result = successOf(respond(buildRequest("initialize", {}, 1))) as InitializeResult;
    expect(result.protocolVersion).toBe("2024-11-05");
    expect(result.serverInfo).toEqual({ name: "hello-agents-mcp-server", version: "1.0.0" });
    expect(result.capabilities).toEqual({ tools: {} });
  });

  it("tools/list 返回工具定义与 inputSchema", () => {
    const result = successOf(respond(buildRequest("tools/list", undefined, 2))) as {
      tools: McpToolDefinition[];
    };
    expect(result.tools.map((t) => t.name)).toEqual(["calculator", "get_time"]);
    const calculator = result.tools[0]!;
    expect(calculator.inputSchema.type).toBe("object");
    expect(calculator.inputSchema.required).toEqual(["expression"]);
  });

  it("tools/call 分发 calculator（2+3*4=14）", () => {
    const result = successOf(
      respond(buildRequest("tools/call", { name: "calculator", arguments: { expression: "2+3*4" } }, 3)),
    ) as ToolCallResult;
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toBe("14");
  });

  it("tools/call 参数缺失返回 InvalidParams JSON-RPC 错误", () => {
    const response = respond(buildRequest("tools/call", { arguments: {} }, 4));
    expect(isRpcError(response)).toBe(true);
    expect((response as JsonRpcFailure).error.code).toBe(ErrorCode.InvalidParams);
  });

  it("未知工具返回 content+isError 而非 JSON-RPC 错误（让 LLM 读到错误文本）", () => {
    const response = respond(
      buildRequest("tools/call", { name: "no_such_tool", arguments: {} }, 5),
    );
    expect(isRpcError(response)).toBe(false);
    const result = (response as JsonRpcSuccess).result as ToolCallResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Error: 未知工具");
  });

  it("工具执行异常同样以 isError 结果返回", () => {
    const response = respond(
      buildRequest("tools/call", { name: "calculator", arguments: { expression: "1/0" } }, 6),
    );
    expect(isRpcError(response)).toBe(false);
    const result = (response as JsonRpcSuccess).result as ToolCallResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("除数不能为 0");
  });

  it("未知方法返回 MethodNotFound", () => {
    const response = respond(buildRequest("unknown/method", undefined, 7));
    expect(isRpcError(response)).toBe(true);
    expect((response as JsonRpcFailure).error.code).toBe(ErrorCode.MethodNotFound);
  });

  it("非法消息返回 InvalidRequest", () => {
    expect(isRpcError(respond({ jsonrpc: "1.0", method: "x", id: 1 }))).toBe(true);
    expect(isRpcError(respond({ jsonrpc: "2.0", id: 1 }))).toBe(true);
    expect(isRpcError(respond([buildRequest("ping", undefined, 1)]))).toBe(true);
  });
});

describe("evaluateExpression 安全求值（calculator 工具）", () => {
  it("四则运算与优先级", () => {
    expect(evaluateExpression("2+3*4")).toBe(14);
    expect(evaluateExpression("(2+3)*4")).toBe(20);
    expect(evaluateExpression("10/4")).toBe(2.5);
    expect(evaluateExpression("-3 + 5")).toBe(2);
    expect(evaluateExpression("1.5 * 2")).toBe(3);
  });

  it("拒绝注入与非法输入（绝不使用 eval）", () => {
    expect(() => evaluateExpression("process.exit()")).toThrow("非法字符");
    expect(() => evaluateExpression("1 + a")).toThrow("非法字符");
    expect(() => evaluateExpression("")).toThrow("空表达式");
    expect(() => evaluateExpression("1 / 0")).toThrow("除数不能为 0");
    expect(() => evaluateExpression("(1+2")).toThrow("右括号");
  });
});
