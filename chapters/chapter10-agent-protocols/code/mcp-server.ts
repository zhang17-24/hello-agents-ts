/**
 * 第 10 章：最小 MCP Server（streamable HTTP 传输）
 *
 * 对应原书 10.5 节「构建自定义 MCP 服务器」（原书基于 FastMCP）。
 * TS 版只用 Node 内置模块：node:http 负责传输，JSON-RPC 逻辑全部在 mcp-core.ts（纯函数）。
 *
 * 运行：
 *   npx tsx chapters/chapter10-agent-protocols/code/mcp-server.ts
 *
 * curl 验证 JSON-RPC 握手：
 *   curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
 *     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0.0.1"}}}'
 *   curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
 *     -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
 *   curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
 *     -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"calculator","arguments":{"expression":"25*16+8/2"}}}'
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import {
  buildDefaultToolset,
  buildError,
  ErrorCode,
  handleJsonRpcMessage,
  type McpToolset,
} from "./mcp-core.js";

export const DEFAULT_PORT = 9380;
const MAX_BODY_BYTES = 1024 * 1024;

/** 启动 MCP Server（供本文件 main 与 mcp-tool-adapter.ts 复用） */
export function startMcpServer(port: number = DEFAULT_PORT): Promise<Server> {
  const toolset = buildDefaultToolset();

  const server = createServer((req, res) => {
    handleHttpRequest(req, res, toolset);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

/**
 * HTTP 层只做三件事：收包 → 交给纯函数路由器 → 回包。
 * JSON-RPC 错误也返回 HTTP 200（错误是协议内消息，不是传输层错误）。
 */
function handleHttpRequest(req: IncomingMessage, res: ServerResponse, toolset: McpToolset): void {
  const url = req.url ?? "/";
  if (req.method !== "POST" || url !== "/mcp") {
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify(buildError(null, ErrorCode.InvalidRequest, "只接受 POST /mcp")));
    return;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;

  req.on("data", (chunk: Buffer) => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      res.writeHead(413, { "content-type": "application/json" });
      res.end(JSON.stringify(buildError(null, ErrorCode.InvalidRequest, "请求体过大")));
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", () => {
    if (tooLarge) return;

    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(buildError(null, ErrorCode.ParseError, "请求体不是合法 JSON")));
      return;
    }

    const response = handleJsonRpcMessage(raw, toolset);
    if (response === null) {
      // 通知（无 id）：执行但不响应
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
  });
}

async function main(): Promise<void> {
  const rawPort = process.env["MCP_PORT"];
  const port = rawPort && !Number.isNaN(Number(rawPort)) ? Number(rawPort) : DEFAULT_PORT;
  await startMcpServer(port);

  console.log("=".repeat(64));
  console.log("最小 MCP Server（streamable HTTP）已启动");
  console.log(`地址: http://127.0.0.1:${port}/mcp`);
  console.log("=".repeat(64));
  console.log("curl 验证握手（initialize）:");
  console.log(
    `curl -s -X POST http://127.0.0.1:${port}/mcp -H 'content-type: application/json' \\\n` +
      `  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0.0.1"}}}'`,
  );
  console.log("\n工具列表（tools/list）:");
  console.log(
    `curl -s -X POST http://127.0.0.1:${port}/mcp -H 'content-type: application/json' \\\n` +
      `  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'`,
  );
  console.log("\n调用工具（tools/call）:");
  console.log(
    `curl -s -X POST http://127.0.0.1:${port}/mcp -H 'content-type: application/json' \\\n` +
      `  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"calculator","arguments":{"expression":"25*16+8/2"}}}'`,
  );
  console.log("\n按 Ctrl+C 停止");
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
