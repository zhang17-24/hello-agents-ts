/**
 * 第 10 章：最小 MCP Client（fetch + JSON-RPC）
 *
 * 对应原书 10.2.2 节「使用 MCP 客户端」（原书基于 FastMCP 的 MCPClient）。
 * TS 版只用原生 fetch：把 JSON-RPC 请求 POST 到 MCP Server，校验并解析响应。
 * 完整流程：initialize（握手）→ tools/list（发现）→ tools/call（调用）。
 *
 * 运行（先启动 mcp-server.ts）：
 *   npx tsx chapters/chapter10-agent-protocols/code/mcp-client.ts
 */
import { pathToFileURL } from "node:url";
import {
  buildRequest,
  isRpcError,
  parseJsonRpcResponse,
  type InitializeResult,
  type McpToolDefinition,
  type ToolCallContent,
  type ToolCallResult,
} from "./mcp-core.js";

export const DEFAULT_MCP_URL = "http://127.0.0.1:9380/mcp";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export class McpClient {
  private nextId = 1;

  constructor(
    private readonly url: string = DEFAULT_MCP_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** 发送一条 JSON-RPC 请求并返回 result（协议错误抛异常） */
  async request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextId++;
    const response = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(buildRequest(method, params, id)),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    const body: unknown = await response.json();
    const parsed = parseJsonRpcResponse(body);
    if (isRpcError(parsed)) {
      throw new Error(`JSON-RPC 错误 ${parsed.error.code}: ${parsed.error.message}`);
    }
    return parsed.result;
  }

  /** 握手：协商协议版本与能力 */
  initialize(): Promise<InitializeResult> {
    return this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "hello-agents-mcp-client", version: "1.0.0" },
    }) as Promise<InitializeResult>;
  }

  /** 发现工具：拿到每个工具的名称、描述与参数 Schema */
  async listTools(): Promise<McpToolDefinition[]> {
    const result = await this.request("tools/list");
    const tools = asRecord(result)?.["tools"];
    if (!Array.isArray(tools)) {
      throw new Error("tools/list 返回格式错误");
    }
    return tools as McpToolDefinition[];
  }

  /** 调用工具：返回 MCP 标准 content 结构（错误以 isError 标记而非抛异常） */
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const result = await this.request("tools/call", { name, arguments: args });
    const record = asRecord(result);
    const content = record?.["content"];
    if (!record || !Array.isArray(content)) {
      throw new Error("tools/call 返回格式错误");
    }
    const items: ToolCallContent[] = content.map((item) => {
      const r = asRecord(item);
      if (r?.["type"] === "text" && typeof r["text"] === "string") {
        return { type: "text", text: r["text"] };
      }
      return { type: "text", text: JSON.stringify(item) };
    });
    return { content: items, isError: record["isError"] === true };
  }
}

async function main(): Promise<void> {
  const url = process.env["MCP_SERVER_URL"] ?? DEFAULT_MCP_URL;
  const client = new McpClient(url);

  console.log("=".repeat(64));
  console.log(`MCP Client → ${url}`);
  console.log("=".repeat(64));

  try {
    // 1. 握手
    const init = await client.initialize();
    console.log("\n[1] initialize 握手成功:");
    console.log(`    服务端: ${init.serverInfo.name} v${init.serverInfo.version}`);
    console.log(`    协议版本: ${init.protocolVersion}`);

    // 2. 发现工具
    const tools = await client.listTools();
    console.log(`\n[2] tools/list 发现 ${tools.length} 个工具:`);
    for (const tool of tools) {
      console.log(`    - ${tool.name}: ${tool.description}`);
    }

    // 3. 调用工具
    const calc = await client.callTool("calculator", { expression: "25 * 16 + 8 / 2" });
    console.log('\n[3] tools/call calculator("25 * 16 + 8 / 2"):');
    console.log(`    ${calc.content.map((c) => c.text).join("\n")}`);

    const time = await client.callTool("get_time", { timezone: "Asia/Shanghai" });
    console.log('\n[4] tools/call get_time({"timezone": "Asia/Shanghai"}):');
    console.log(`    ${time.content.map((c) => c.text).join("\n")}`);

    // 4. 错误处理：调用不存在的工具（isError=true，而不是异常）
    const bad = await client.callTool("no_such_tool", {});
    console.log('\n[5] tools/call no_such_tool（演示错误回传）:');
    console.log(`    isError=${bad.isError ? "true" : "false"}`);
    console.log(`    ${bad.content.map((c) => c.text).join("\n")}`);

    console.log("\nclient → server 完整调用链路验证通过。");
  } catch (err) {
    console.error(`\n连接失败: ${err instanceof Error ? err.message : String(err)}`);
    console.error("请先启动 MCP Server: npx tsx chapters/chapter10-agent-protocols/code/mcp-server.ts");
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
