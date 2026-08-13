# 第十章 智能体通信协议（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter10/第十章%20智能体通信协议.md)
> 本章代码：`code/`（npx tsx 直接运行，测试用 vitest）

在前面的章节中，我们构建了功能完备的单体智能体：它具备推理（第四章）、工具调用（第四章、第七章）和记忆（第八章）能力。但当我们尝试构建更复杂的 AI 系统时，自然会问：**如何让智能体与外部世界高效交互？如何让多个智能体相互协作？**

这正是智能体通信协议要解决的问题。本章介绍业界主流的三种协议——**MCP**（智能体与工具的标准化通信）、**A2A**（智能体间的点对点协作）、**ANP**（大规模智能体网络），并用 TypeScript 从零实现 MCP 与 A2A 的最小可用版本。

与前面章节「亲手造轮子理解机制」的风格一致，本章的 MCP Server / Client / A2A Agent 全部**零运行时依赖**：只用 `node:http` + `fetch` + JSON 处理。学完本章你不仅会用协议，还知道协议内部到底发生了什么。

## 10.1 为什么需要智能体通信协议

### 10.1.1 单体智能体的三个限制

回顾第七章构建的 ReAct 智能体，它已经能独立完成任务。但假设你要构建一个智能研究助手，它需要访问 GitHub、数据库、天气服务：

```typescript
// 传统方式：为每个服务手写适配器（伪代码）
class GitHubTool implements Tool { /* 手写 GitHub API 适配器 */ }
class DatabaseTool implements Tool { /* 手写数据库连接与查询 */ }
class WeatherTool implements Tool { /* 手写天气 API 适配器 */ }

agent.addTool(new GitHubTool());
agent.addTool(new DatabaseTool());
agent.addTool(new WeatherTool());
// 每接入一个新服务，都要重复一遍：HTTP 请求、错误处理、认证……
```

这种方式存在三个根本性限制：

1. **工具集成的困境**：每个新服务都要手写 Tool 类，工作量大，且不同开发者写的工具无法互相兼容——**M×N 问题**（M 个服务 × N 个框架，需要 M×N 个适配器）；
2. **能力扩展的瓶颈**：智能体能力被锁死在预定义的工具集内，无法在运行时动态发现新服务；
3. **协作的缺失**：任务复杂到需要多个专业智能体协作（研究员 + 撰写员 + 编辑）时，只能手动编排。

**通信协议的核心价值**是提供标准化接口：**工具标准化**（所有服务用同一套方式被访问）、**生态互通**（社区写好的 MCP Server 你一行代码就能接入，你写的也能被全世界复用）。就像 USB-C 统一了设备连接方式，协议统一了智能体的「接口」。

有了 MCP，上面的代码变成：

```typescript
// 协议方式：连接社区/自己提供的 MCP Server，自动获得全部工具
const github = new McpClient("http://.../github");   // 社区 GitHub MCP Server
const weather = new McpClient("http://.../weather"); // 自己写的天气 MCP Server（本章 10.2.5）
// 无需手写任何适配器，工具列表动态发现（tools/list）
```

### 10.1.2 协议 vs 框架：MCP 与第七章自建框架的关系

初学最容易混淆的一点：**MCP 是协议，第七章的 Tool/ToolRegistry 是框架**。两者不冲突，反而互补：

| 维度 | 第七章框架（Tool / ToolRegistry） | MCP 协议 |
|------|----------------------------------|----------|
| 通信范围 | **进程内**函数调用 | **进程间** RPC（stdio / HTTP / SSE） |
| 类型传递 | 直接传 TS 对象 | JSON 序列化，跨语言 |
| 工具实现 | 与 Agent 同进程、同语言 | 独立进程，可以是 Python / Go / 任何语言 |
| 发现机制 | 编译期注册 | 运行时动态发现（`tools/list`） |
| 类比 | 函数调用 | HTTP API |

打个比方：第七章的 `ToolRegistry.call("calculator", ...)` 是「函数调用」，MCP 的 `tools/call` 是「远程调用同一个函数的 HTTP 协议」。**框架负责编排（循环、提示词、注册表），协议负责连接（跨进程发现与调用）**。

桥梁是双向的：

- **协议 → 框架**：MCP Server 暴露的工具，通过适配器动态展开为框架的 `Tool`，注册进 `ToolRegistry`（本章 10.4 节的 `code/mcp-tool-adapter.ts` 完整演示，对应原书 MCPTool 的「自动展开」机制）；
- **框架 → 协议**：框架里的任何 Tool 本质上都能包装成 MCP Server 的工具（本章的 `mcp-core.ts` 就是一个最小包装器）。

其实你早就写过「协议客户端」：第三章的 `LlmClient` 就是 OpenAI 兼容协议的客户端——把 HTTP + JSON 细节封装好，上层 Agent 只看到 `chat()`。MCP 客户端是同一思路：封装好 JSON-RPC，上层只看到 `listTools()` / `callTool()`。

### 10.1.3 三种协议对比与选择

| 协议 | 解决什么问题 | 通信双方 | 设计哲学 | 生态成熟度 |
|------|-------------|----------|----------|------------|
| **MCP**（Anthropic 提出） | 智能体 ↔ 工具/资源 | Agent 与 MCP Server | 「上下文共享」：统一工具访问 + 富上下文 | 成熟，社区 Server 丰富 |
| **A2A**（Google 提出） | 智能体 ↔ 智能体 | Agent 与 Agent | 「对等通信」：无中心协调器的点对点协作 | 发展中，官方 SDK 完善 |
| **ANP**（社区驱动） | 大规模智能体网络 | Agent 与 Agent 网络 | 「去中心化服务发现」：注册、发现、路由 | 早期，原书亦为概念性模拟 |

选择建议：访问外部服务（文件、数据库、API）选 **MCP**；多智能体小团队协作选 **A2A**；构建大规模开放智能体网络再考虑 **ANP**（目前生态早期，原书也只做概念演示，本章重点实践 MCP 与 A2A）。

## 10.2 MCP：智能体的「USB-C」

MCP（Model Context Protocol）由 Anthropic 提出，核心设计理念是**标准化智能体与外部工具/资源的通信方式**。无论你用 Claude、GPT 还是其他模型，只要支持 MCP，就能无缝访问相同的工具。

### 10.2.1 架构：Host / Client / Server 三层

MCP 采用三层架构，关注点分离：

1. **Host（宿主层）**：用户直接交互的界面（如 Claude Desktop），管理对话流程；
2. **Client（客户端层）**：Host 内置的 MCP Client，与 Server 建立连接、发送请求、接收响应；
3. **Server（服务器层）**：执行实际操作（读文件、查数据库），返回结果。

完整交互流程：用户提问 → Host → LLM 判断需要工具 → MCP Client 连接 → MCP Server 执行 → 返回结果 → LLM 生成回答。**开发者只需专注写 Server**，无需关心 Host/Client 的实现细节。

工具选择是自动化的：Client 连接后先 `tools/list` 获取工具描述 → 转成 LLM 可理解的格式注入上下文 → LLM 根据描述决定调用哪个工具 → 执行 → 结果送回 LLM。所以**工具描述写得越清晰，模型调用越准**（与第四章工具设计的经验完全一致）。

### 10.2.2 底层通信：JSON-RPC 2.0

MCP 的消息层基于 **JSON-RPC 2.0**——一个极简的 RPC 协议，只有四种消息：

```jsonc
// 请求（客户端 → 服务器）
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "calculator", "arguments": { "expression": "25*16" } } }

// 成功响应
{ "jsonrpc": "2.0", "id": 1, "result": { "content": [{ "type": "text", "text": "400" }] } }

// 错误响应（协议级错误：未知方法、参数非法等）
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32601, "message": "未知方法" } }

// 通知（无 id，服务器不响应）
{ "jsonrpc": "2.0", "method": "notifications/initialized" }
```

标准错误码：`-32700` 解析错误、`-32600` 无效请求、`-32601` 方法不存在、`-32602` 参数非法、`-32603` 内部错误。

> **一个关键设计**：MCP 中「工具执行失败」**不**返回 JSON-RPC error，而是返回 `content` 文本 + `isError: true`。因为工具调用方是 LLM——把错误文本放进 content，模型就能「读到」错误并自行纠正（换个参数重试）。这与第四章 `ToolRegistry.call` 的设计一脉相承，本章测试 `mcp.test.ts` 专门验证了这一点。

本章的 `code/mcp-core.ts` 用 TypeScript 类型精确建模了这些消息（`JsonRpcRequest` / `JsonRpcSuccess` / `JsonRpcFailure`），并实现为**纯函数**（`buildRequest` / `buildSuccess` / `buildError` / `parseJsonRpcResponse` / `handleJsonRpcMessage`），可以脱离网络做单元测试。

### 10.2.3 三大能力：tools / resources / prompts

MCP Server 对外提供三种能力：

| 能力 | 性质 | 用途 | 对应方法 |
|------|------|------|----------|
| **Tools** | 主动的（执行操作） | 计算、查询、写入 | `tools/list` → `tools/call` |
| **Resources** | 被动的（提供数据） | 文件内容、数据库快照等上下文 | `resources/list` → `resources/read` |
| **Prompts** | 指导性的（提供模板） | 预定义的提示词模板 | `prompts/list` → `prompts/get` |

本章教学实现聚焦 Tools（原书同样以 Tools 为主），Resources 与 Prompts 只需知道它们存在即可，需要时查官方文档。

### 10.2.4 三种传输方式

MCP 是**传输层无关**的协议，同一套 JSON-RPC 消息可以跑在不同通道上：

| 传输 | 工作方式 | 适用场景 |
|------|----------|----------|
| **stdio** | 本地进程标准输入输出，一行一个 JSON | 本地开发；Claude Desktop 启动 `npx ...` 进程的方式 |
| **SSE** | HTTP + Server-Sent Events，服务器可主动推送 | 远程服务、流式通知（旧版 HTTP 传输） |
| **streamable HTTP** | 单端点 POST + 可选 SSE 响应流 | 当前推荐的远程传输，可独立部署、无状态 |

本章的 `mcp-server.ts` 实现的就是 **streamable HTTP**（POST 到 `/mcp` 端点，JSON-RPC 消息进出）——它是三种传输中最容易用 curl 验证、也最容易理解「HTTP 只是传输层」的一种。

### 10.2.5 动手：用纯 TS 实现最小 MCP Server

对应原书 10.5 节「构建自定义 MCP 服务器」（原书基于 FastMCP）。我们只用 `node:http`，整个 Server 由两层组成：

```
HTTP 传输层（mcp-server.ts）
    │  POST /mcp，收包 / 回包
    ▼
JSON-RPC 路由器（mcp-core.ts 的 handleJsonRpcMessage，纯函数）
    │  按 method 分发：initialize / tools/list / tools/call
    ▼
工具实现（mcp-core.ts 的 McpToolset）
    │  calculator：词法分析 + 递归下降的安全求值（绝不 eval）
    │  get_time：Intl 时区感知的时间查询
```

核心只有三件事：工具定义（名称 + 描述 + JSON Schema + 执行函数）、路由分发、错误处理。工具定义的形状与第七章的 `Tool` 几乎一样：

```typescript
// code/mcp-core.ts（节选）
toolset.register({
  definition: {
    name: "calculator",
    description: "安全计算数学表达式，支持 + - * / 与括号。LLM 不擅长精确算术，交给确定性代码。",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string", description: "数学表达式，如 (2+3)*4" } },
      required: ["expression"],
    },
  },
  execute(args) {
    const expression = args["expression"];
    if (typeof expression !== "string") throw new Error("参数 expression 必须是字符串");
    return evaluateExpression(expression);   // 安全求值器，支持优先级与括号
  },
});
```

消息路由是纯函数（这就是测试能覆盖协议逻辑的原因）：

```typescript
// code/mcp-core.ts（节选）
export function handleJsonRpcMessage(raw: unknown, toolset: McpToolset): JsonRpcResponse | null {
  // 1. 校验 jsonrpc 字段与 method 类型 → InvalidRequest
  // 2. 按 method 分发：
  //    initialize  → 返回协议版本、capabilities、serverInfo
  //    tools/list  → 返回全部工具定义（名称 + 描述 + inputSchema）
  //    tools/call  → 校验 params.name → toolset.call(name, arguments)
  //    ping        → 空结果（可作心跳）
  // 3. 通知（无 id）返回 null，表示不响应
}
```

运行 Server：

```bash
npx tsx chapters/chapter10-agent-protocols/code/mcp-server.ts
```

输出：

```
================================================================
最小 MCP Server（streamable HTTP）已启动
地址: http://127.0.0.1:9380/mcp
================================================================
curl 验证握手（initialize）:
curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0.0.1"}}}'
...
```

用 curl 完成 JSON-RPC 握手三连（initialize → tools/list → tools/call）：

```bash
curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0.0.1"}}}'
# → {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"hello-agents-mcp-server","version":"1.0.0"}}}

curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
# → {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"calculator","description":"安全计算数学表达式，...","inputSchema":{"type":"object","properties":{"expression":{...}},"required":["expression"]}},{"name":"get_time",...}]}}

curl -s -X POST http://127.0.0.1:9380/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"calculator","arguments":{"expression":"25*16+8/2"}}}'
# → {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"404"}]}}
```

注意最后一行的响应结构：`result.content[0].text`——这就是 LLM 实际「看到」的工具结果。

### 10.2.6 动手：MCP Client（fetch + JSON-RPC）

对应原书 10.2.2 节。客户端就是 JSON-RPC 的封装：递增 id、POST、校验响应、抛出协议错误。三个核心方法正好对应原书 MCPClient 的 API：

```typescript
// code/mcp-client.ts（节选）
export class McpClient {
  async request(method: string, params?: unknown): Promise<unknown> {
    // fetch POST → parseJsonRpcResponse 类型守卫 → 协议错误抛异常 → 返回 result
  }
  initialize(): Promise<InitializeResult>  // 握手：协商协议版本与能力
  listTools(): Promise<McpToolDefinition[]> // 发现：拿到名称/描述/参数 Schema
  callTool(name, args): Promise<ToolCallResult> // 调用：返回 content（错误以 isError 标记）
}
```

先启动 Server，再运行 Client（完整跑通 client → server 调用链路）：

```bash
npx tsx chapters/chapter10-agent-protocols/code/mcp-client.ts
```

实际输出：

```
================================================================
MCP Client → http://127.0.0.1:9380/mcp
================================================================

[1] initialize 握手成功:
    服务端: hello-agents-mcp-server v1.0.0
    协议版本: 2024-11-05

[2] tools/list 发现 2 个工具:
    - calculator: 安全计算数学表达式，支持 + - * / 与括号，如 25*16+8/2。LLM 不擅长精确算术，交给确定性代码。
    - get_time: 获取当前时间，可指定 IANA 时区（如 Asia/Shanghai），默认本地时区。

[3] tools/call calculator("25 * 16 + 8 / 2"):
    404

[4] tools/call get_time({"timezone": "Asia/Shanghai"}):
    {
      "timezone": "Asia/Shanghai",
      "iso": "2026-08-13T03:54:41.456Z",
      "formatted": "2026年8月13日星期四 GMT+8 11:54:41"
    }

[5] tools/call no_such_tool（演示错误回传）:
    isError=true
    Error: 未知工具 "no_such_tool"，可用工具：calculator, get_time

client → server 完整调用链路验证通过。
```

注意第 5 步：调用不存在的工具**不抛异常**，而是 `isError=true` + 错误文本——这就是 10.2.2 提到的「让 LLM 读到错误」设计。

### 10.2.7 用官方 SDK 连接真实 MCP Server（步骤说明）

本教程保持**零运行时依赖**，所以上面用纯 TS 手搓了协议。但在真实项目中，建议直接用官方 `@modelcontextprotocol/sdk`（它的 Client/Server 类与本章手写版结构完全同构，只是多了传输抽象、资源/提示等完整能力）。连接真实 MCP Server（如原书的 GitHub MCP）的步骤：

1. **准备**：安装 Node.js ≥ 18，`GITHUB_PERSONAL_ACCESS_TOKEN` 设为你的 GitHub Token；
2. **调试**：先用官方 Inspector 检查某个 Server 提供了哪些工具：
   ```bash
   npx -y @modelcontextprotocol/inspector npx -y @modelcontextprotocol/server-github
   ```
3. **在客户端程序里连接**（官方 SDK 示例，不写入本章代码）：
   ```typescript
   import { Client } from "@modelcontextprotocol/sdk/client/index.js";
   import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
   // 1. new Client({ name, version })
   // 2. client.connect(new StdioClientTransport({ command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }))
   // 3. client.listTools() → client.callTool({ name: "search_repositories", arguments: { query } })
   // 与本章 McpClient 的 initialize → listTools → callTool 流程一模一样
   ```
4. **在 Claude Desktop 等 Host 中配置**：`claude_desktop_config.json` 的 `mcpServers` 里加一条 `command`/`args` 即可。

原书的「GitHubMCP 实战」「多智能体文档助手」就是在这三步之上叠加 Agent 编排：把 `search_repositories` 工具交给搜索 Agent，把 filesystem 工具交给文档 Agent。**本章的 `mcp-server.ts`/`mcp-client.ts` 正是那个案例的「骨架」**——把 `execute` 里的函数换成 GitHub API 调用（一个 fetch），你就有自己的 GitHub MCP Server 了。

社区生态三件套（找现成 Server 先去这里）：

- [Awesome MCP Servers](https://github.com/punkpeye/awesome-mcp-servers) —— 社区精选列表；
- [MCP Servers 目录](https://mcpservers.org/) —— 带搜索与使用说明；
- [官方 servers 仓库](https://github.com/modelcontextprotocol/servers) —— Anthropic 维护，质量与文档最好。

## 10.3 A2A：智能体之间的对话

MCP 解决「智能体与工具」，A2A（Agent-to-Agent Protocol，Google 提出）解决「智能体与智能体」。当一个任务需要研究员、撰写员、编辑协作时，它们之间要通信、委托任务、同步状态。

### 10.3.1 设计动机：从星型到点对点

传统多智能体系统用**中央协调器**（星型拓扑），有三个问题：

- **单点故障**：协调器挂了全系统瘫痪；
- **性能瓶颈**：所有通信挤过中心节点；
- **扩展困难**：增删智能体都要改中心逻辑。

A2A 采用**点对点（P2P）架构**：每个 Agent 既是服务提供者也是消费者，可以直接对话、协商，无需中心节点——像人类团队一样协作。

### 10.3.2 核心概念

| 概念 | 说明 |
|------|------|
| **Agent Card** | 能力的 JSON「名片」（名称、描述、技能列表、地址），通过 `GET /.well-known/agent.json` 暴露——**代理发现**的基础 |
| **Task（任务）** | 协作的基本单位，带**生命周期**：`submitted → working → completed / failed`，支持进度跟踪与异常处理 |
| **Artifact（工件）** | 任务产出物（文本、文件等），随任务结果返回 |
| **消息类型** | 教学简化版：`task`（发任务）/ `task_result`（返回结果）；官方完整协议为 `Message`（含 `parts`）+ `Task` + 流式事件 |

### 10.3.3 动手：A2A 最小实现（两个 Agent 互发）

对应原书 10.3.2 / 10.3.3 节。TS 版不依赖 a2a-sdk，用 HTTP + JSON 实现协议核心思想——每个 Agent 都有两个「半身」：

```typescript
// code/a2a-agent.ts（节选）
export class A2AAgent {
  // —— 服务器半身：响应其他 Agent 的任务 ——
  // GET  /.well-known/agent.json → Agent Card（代理发现）
  // POST /tasks → 解析任务消息 → 技能分发 → 任务生命周期流转 → task_result

  // —— 客户端半身：向其他 Agent 发任务（P2P）——
  async discoverAgent(agentUrl: string): Promise<AgentCard>   // 先读对方名片
  async sendTask(agentUrl: string, text: string): Promise<A2ATaskResult> // 再派任务
}
```

Agent Card 就是「能力名片」，对等发现靠它：

```jsonc
// GET http://127.0.0.1:9381/.well-known/agent.json
{
  "protocol": "a2a",
  "version": "0.1.0",
  "name": "researcher",
  "description": "负责搜索和分析资料的 Agent",
  "url": "http://127.0.0.1:9381",
  "capabilities": {
    "skills": [{ "id": "research", "name": "研究", "description": "研究指定主题，返回结构化发现" }]
  }
}
```

技能分发沿用原书的约定：消息第一段是技能 id，其余是参数（`"research AI在医疗领域的应用"`）。运行演示（研究员 ↔ 撰写员，进程内互发，零依赖）：

```bash
npx tsx chapters/chapter10-agent-protocols/code/a2a-agent.ts
```

实际输出（节选，完整输出见本文件 10.3 节运行时的控制台）：

```
================================================================
A2A 演示：两个智能体点对点协作（研究员 → 撰写员）
================================================================

[1] 撰写员发现研究员（GET /.well-known/agent.json）:
{ "protocol": "a2a", "name": "researcher", "url": "http://127.0.0.1:9381",
  "capabilities": { "skills": [ { "id": "research", ... } ] } }

[researcher] 收到任务 task-1（状态: submitted）: research AI在医疗领域的应用...
[researcher] 任务 task-1 状态: working（执行技能 research）
[researcher] 任务 task-1 状态: completed

[2] 撰写员 → 研究员 任务完成，返回 task_result:
{ "kind": "task_result", "id": "task-1", "agentName": "researcher", "status": "completed",
  "artifact": { "kind": "text", "text": "{ \"topic\": \"AI在医疗领域的应用\", \"findings\": ..., \"sources\": [...] }" } }

[writer] 收到任务 task-1（状态: submitted）: write { "topic": ...
[writer] 任务 task-1 状态: completed

[3] 研究员 → 撰写员 任务完成，返回 task_result:
{ "kind": "task_result", "id": "task-1", "agentName": "writer", "status": "completed",
  "artifact": { "kind": "text", "text": "# AI在医疗领域的应用\n\n基于研究结果撰写的文章内容（教学演示）..." } }

[researcher] 收到任务 task-2（状态: submitted）: unknown_skill 测试未知技能...
[researcher] 任务 task-2 状态: failed（未知技能）

[4] 未知技能 → 任务 failed:
{ "kind": "task_result", "id": "task-2", "agentName": "researcher", "status": "failed",
  "artifact": null, "error": "未知技能 \"unknown_skill\"，可用技能: research" }

两个 Agent 互发演示完成。
```

对照着看三个教学要点：

1. **发现**：撰写员先读研究员的 Agent Card，才知道对方有什么技能——对应官方 A2A 请求生命周期第一步「代理发现」；
2. **生命周期**：每个任务的状态从 `submitted` → `working` → `completed`（或 `failed`）流转，日志完整可追踪；
3. **失败可诊断**：未知技能时任务进入 `failed` 并带回错误原因，而不是抛异常断链。

> **与官方 A2A 的差异**：官方 A2A 用 JSON-RPC over HTTP + `Message`/`Part` 结构化消息 + 流式事件，支持 SSE 与多轮协商。本章为教学做了简化（task / task_result 两种消息、纯 HTTP），但 Agent Card、任务生命周期、P2P 三个核心思想与官方一致。生产环境请直接用官方 `@a2asdk/...` 或各语言的参考实现。

## 10.4 与自建框架整合：把 MCP 工具接入 ToolRegistry

对应原书 10.2.4 节「MCP 工具的自动展开机制」。这一步回答 10.1.2 的问题：协议如何为框架服务？

```typescript
// code/mcp-tool-adapter.ts（节选）
export async function mcpServerToTools(client: McpClient, prefix: string): Promise<ToolRegistry> {
  const definitions = await client.listTools();          // 1. 动态发现远程工具
  const registry = new ToolRegistry();
  for (const def of definitions) {
    const tool: Tool<Record<string, unknown>, string> = {
      name: `${prefix}_${def.name}`,                     // 2. 前缀命名（如 mcp_calculator），避免多 Server 重名冲突
      description: `[MCP 远程工具] ${def.description}`,
      parameters: def.inputSchema,                       // 3. JSON Schema 原样复用
      async execute(args) {
        const result = await client.callTool(def.name, args); // 4. 远程调用
        return result.content.map((c) => c.text).join("\n");
      },
    };
    registry.register(tool);
  }
  return registry;
}
```

运行（进程内自动启动 MCP Server，无需手动开两个终端）：

```bash
npx tsx chapters/chapter10-agent-protocols/code/mcp-tool-adapter.ts
```

实际输出：

```
================================================================
演示：MCP 协议 ↔ 第 7 章框架（ToolRegistry）的桥
================================================================

[1] 动态发现的远程工具已注册进 ToolRegistry:
    - mcp_calculator（MCP 工具，通过 HTTP 调用）
    - mcp_get_time（MCP 工具，通过 HTTP 调用）

[2] registry.call("mcp_calculator", '{"expression":"25 * 16"}') →
    400

[3] registry.call("mcp_get_time", '{"timezone":"Asia/Shanghai"}') →
    {
      "timezone": "Asia/Shanghai",
      "iso": "2026-08-13T03:54:52.918Z",
      "formatted": "2026年8月13日星期四 GMT+8 11:54:52"
    }

[4] registry.call("mcp_no_such_tool", "{}") →（错误以文本回传）
    Error: 未知工具 "mcp_no_such_tool"，可用工具：mcp_calculator, mcp_get_time
```

注册进 `ToolRegistry` 之后，这些远程工具与第四章的本地 `searchTool`、`calculatorTool` **用法完全一致**——`ReActAgent` / `SimpleAgent` 可以直接把它们放进 `tools` 选项，Agent 甚至不知道工具在另一个进程里。这正是「自动展开」机制的价值：**协议负责发现与远程调用，框架负责注册与编排**。

## 10.5 本章小结

- **为什么需要协议**：手写适配器是 M×N 问题；协议带来工具标准化、生态互通、动态发现；
- **协议 vs 框架**：MCP 是进程间协议，第七章 Tool/ToolRegistry 是进程内框架；两者通过适配器互连（`mcp-tool-adapter.ts`）；
- **MCP 三要素**：Host/Client/Server 三层架构；JSON-RPC 2.0 消息层（请求/响应/错误/通知）；tools/resources/prompts 三种能力；stdio/SSE/streamable HTTP 三种传输；
- **关键设计**：工具错误以 `content + isError` 回传而非协议错误——让 LLM 读到错误并自纠错；传输层与协议逻辑分离，协议核心是纯函数、可测试；
- **A2A 三要素**：Agent Card（能力名片 + 发现）、任务生命周期（submitted→working→completed/failed）、P2P 对等通信（每个 Agent 同时是服务器与客户端）；
- **实用主义**：真实项目直接用官方 SDK（`@modelcontextprotocol/sdk`、a2a-sdk），本章手写实现是为了理解协议内部机制。

### 习题

1. 在 10.1.2 中对比了协议与框架。假设你要把第七章的 `myCalculatorTool` 暴露成一个远程 MCP Server，需要做哪些改动？反之，把本章 `mcp-server.ts` 的 `get_time` 工具接入 `ReActAgent` 呢？
2. 本章 Server 只实现了 `initialize` / `tools/list` / `tools/call`。仿照 `tools/list` 的实现，给 `mcp-core.ts` 添加 `prompts/list` 方法（返回 1 个提示词模板），并补上对应测试。
3. `tools/call` 的参数校验目前只检查了 `name` 是字符串。请为 `calculator` 增加参数 Schema 校验（expression 必填且为 string），非法时返回 `InvalidParams`。
4. 在 10.3.3 的演示中，研究员返回的研究结果是「写死」的。请给它接上真实的搜索或 LLM 能力（提示：参考第四章的 `searchTool`，或 `src/` 里的 `LlmClient`），让 `research` 技能真正产出内容。
5. 撰写员给研究员派任务前，如何利用 Agent Card 的 `capabilities.skills` 判断对方是否支持某个技能？请实现 `sendTask` 的「发现 → 能力检查 → 派任务」三步流程。

### 参考文献

- [Model Context Protocol 官方文档](https://modelcontextprotocol.io)
- [A2A Protocol 官方文档](https://a2a-protocol.org/latest/)
- [Agent Network Protocol 技术白皮书](https://arxiv.org/abs/2508.00007)（ANP，概念性了解）
- [官方 MCP Servers 仓库](https://github.com/modelcontextprotocol/servers)

**下一章预告**：第十一章开始进入进阶能力（工具工程与生产化实践），我们会在真实的多智能体系统中综合运用本章的 MCP 与 A2A。
