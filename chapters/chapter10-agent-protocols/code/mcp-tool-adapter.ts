/**
 * 第 10 章：把 MCP Server 的工具接入第 7 章自建框架
 *
 * 对应原书 10.2.4 节「MCP 工具的自动展开机制」（原书 MCPTool.get_expanded_tools）。
 * 演示「协议 → 框架」的桥：
 *   1. 通过 MCP 协议动态发现远程工具（tools/list）；
 *   2. 为每个远程工具生成一个框架 Tool（前缀命名避免冲突）；
 *   3. 注册进核心库 ToolRegistry——之后与第 4/7 章的本地工具用法完全一致。
 *
 * 运行（进程内自动启动 MCP Server，无需手动开两个终端）：
 *   npx tsx chapters/chapter10-agent-protocols/code/mcp-tool-adapter.ts
 */
import { pathToFileURL } from "node:url";
import { ToolRegistry } from "../../../src/index.js";
import type { Tool } from "../../../src/index.js";
import { DEFAULT_MCP_URL, McpClient } from "./mcp-client.js";
import { DEFAULT_PORT, startMcpServer } from "./mcp-server.js";

/**
 * 动态展开：把 MCP Server 上的所有工具注册为框架 Tool。
 * @param prefix 工具名前缀（如 "mcp"），避免多个 MCP Server 的工具重名冲突
 */
export async function mcpServerToTools(client: McpClient, prefix: string): Promise<ToolRegistry> {
  const definitions = await client.listTools();
  const registry = new ToolRegistry();
  for (const def of definitions) {
    const tool: Tool<Record<string, unknown>, string> = {
      name: `${prefix}_${def.name}`,
      description: `[MCP 远程工具] ${def.description}`,
      parameters: def.inputSchema,
      async execute(args) {
        const result = await client.callTool(def.name, args);
        // 与框架约定一致：错误以 "Error: ..." 文本回传（MCP 的 isError 内容已自带 Error 前缀）
        return result.content.map((c) => c.text).join("\n");
      },
    };
    registry.register(tool);
  }
  return registry;
}

async function main(): Promise<void> {
  console.log("=".repeat(64));
  console.log("演示：MCP 协议 ↔ 第 7 章框架（ToolRegistry）的桥");
  console.log("=".repeat(64));

  // 进程内启动 MCP Server。真实场景中它是独立进程（本地 stdio 或远程 HTTP），
  // 这里用 HTTP 连接与真实使用方式完全一致。
  const server = await startMcpServer(DEFAULT_PORT);
  try {
    const client = new McpClient(DEFAULT_MCP_URL);
    await client.initialize();

    // 动态发现远程工具 → 注册进框架 ToolRegistry
    const registry = await mcpServerToTools(client, "mcp");
    console.log("\n[1] 动态发现的远程工具已注册进 ToolRegistry:");
    for (const def of registry.definitions()) {
      console.log(`    - ${def.function.name}（MCP 工具，通过 HTTP 调用）`);
    }

    // 与第 4/7 章本地工具完全一致的调用方式
    console.log('\n[2] registry.call("mcp_calculator", \'{"expression":"25 * 16"}\') →');
    console.log(`    ${await registry.call("mcp_calculator", '{"expression": "25 * 16"}')}`);

    console.log('\n[3] registry.call("mcp_get_time", \'{"timezone":"Asia/Shanghai"}\') →');
    console.log(`    ${await registry.call("mcp_get_time", '{"timezone": "Asia/Shanghai"}')}`);

    // 远程工具错误同样以文本回传，框架内 Agent 可以自纠错
    console.log('\n[4] registry.call("mcp_no_such_tool", "{}") →（错误以文本回传）');
    console.log(`    ${await registry.call("mcp_no_such_tool", "{}")}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
