/**
 * 第 10 章：A2A（Agent-to-Agent）最小实现（教学版）
 *
 * 对应原书 10.3 节（原书基于 a2a-sdk）。TS 版只保留协议的核心思想，用 HTTP + JSON 实现：
 *   - Agent Card：JSON 描述的「能力名片」，通过 GET /.well-known/agent.json 暴露（代理发现）；
 *   - 任务生命周期：submitted → working → completed / failed；
 *   - 消息类型（教学简化版）：task / task_result（官方完整协议为 Message/Part + JSON-RPC）；
 *   - 点对点：每个 Agent 同时是「服务器」（响应任务）和「客户端」（发起任务），无中心协调器。
 *
 * 运行（两个 agent 进程内互发，零依赖、无需外部服务）：
 *   npx tsx chapters/chapter10-agent-protocols/code/a2a-agent.ts
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

export type TaskStatus = "submitted" | "working" | "completed" | "failed";

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  /** 技能实现：输入任务文本（不含技能前缀），输出工件文本 */
  handle: (text: string) => string;
}

/** Agent Card：能力的 JSON 名片，对等发现靠它（对应官方 Agent Card 规范） */
export interface AgentCard {
  protocol: "a2a";
  version: string;
  name: string;
  description: string;
  url: string;
  capabilities: { skills: { id: string; name: string; description: string }[] };
}

/** 任务消息：官方 A2A 为 Message { parts: [...] }，这里是教学简化版 */
export interface TaskMessage {
  role: "user";
  parts: { kind: "text"; text: string }[];
}

export interface A2ATask {
  kind: "task";
  id: string;
  agentName: string;
  message: TaskMessage;
  status: TaskStatus;
}

/** 任务结果：官方 A2A 为 task 消息 + Artifact，这里是教学简化版 */
export interface A2ATaskResult {
  kind: "task_result";
  id: string;
  agentName: string;
  status: "completed" | "failed";
  artifact: { kind: "text"; text: string } | null;
  error?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isAgentCard(raw: unknown): raw is AgentCard {
  const obj = asRecord(raw);
  return (
    obj !== null &&
    obj["protocol"] === "a2a" &&
    typeof obj["name"] === "string" &&
    typeof obj["url"] === "string"
  );
}

function isTaskResult(raw: unknown): raw is A2ATaskResult {
  const obj = asRecord(raw);
  return (
    obj !== null &&
    obj["kind"] === "task_result" &&
    typeof obj["id"] === "string" &&
    (obj["status"] === "completed" || obj["status"] === "failed")
  );
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * A2A 智能体：既有「服务器」半身（响应其他 Agent 的任务），
 * 也有「客户端」半身（向其他 Agent 发任务）——这正是 A2A 的对等（P2P）设计。
 */
export class A2AAgent {
  private server: Server | null = null;
  private taskSeq = 1;

  constructor(
    readonly name: string,
    readonly description: string,
    readonly skills: AgentSkill[],
    private readonly port: number,
  ) {}

  /** Agent Card：能力的 JSON 名片 */
  card(): AgentCard {
    return {
      protocol: "a2a",
      version: "0.1.0",
      name: this.name,
      description: this.description,
      url: `http://127.0.0.1:${this.port}`,
      capabilities: {
        skills: this.skills.map((s) => ({ id: s.id, name: s.name, description: s.description })),
      },
    };
  }

  /** 启动「服务器」半身 */
  start(): Promise<Server> {
    const server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", () => {
        server.off("error", reject);
        this.server = server;
        resolve(server);
      });
    });
  }

  stop(): Promise<void> {
    if (!this.server) return Promise.resolve();
    const server = this.server;
    this.server = null;
    return closeServer(server);
  }

  // ---------------- 服务器半身 ----------------

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";

    // 代理发现：暴露 Agent Card（官方规范路径为 /.well-known/agent.json）
    if (req.method === "GET" && (url === "/.well-known/agent.json" || url === "/agent-card")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(this.card(), null, 2));
      return;
    }

    // 任务发送：POST /tasks
    if (req.method === "POST" && url === "/tasks") {
      await this.handleTask(req, res);
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `不支持 ${req.method ?? "?"} ${url}` }));
  }

  private async handleTask(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyText = await readBody(req);
    let body: unknown;
    try {
      body = JSON.parse(bodyText);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "请求体不是合法 JSON" }));
      return;
    }

    const message = asRecord(body)?.["message"];
    const parts = asRecord(message)?.["parts"];
    const firstPart = Array.isArray(parts) ? parts[0] : undefined;
    const text = asRecord(firstPart)?.["text"];
    if (typeof text !== "string") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "消息格式错误：需要 message.parts[0].text" }));
      return;
    }

    // 任务生命周期：submitted → working → completed / failed
    const taskId = `task-${this.taskSeq++}`;
    console.log(`[${this.name}] 收到任务 ${taskId}（状态: submitted）: ${text.slice(0, 50)}...`);

    res.writeHead(200, { "content-type": "application/json" });

    // 技能分发：消息第一段是技能 id，其余为参数（对应原书 "research 主题" 约定）
    const match = /^(\S+)\s*([\s\S]*)$/.exec(text);
    const skillId = match?.[1] ?? "";
    const skill = this.skills.find((s) => s.id === skillId);
    if (!skill) {
      const result: A2ATaskResult = {
        kind: "task_result",
        id: taskId,
        agentName: this.name,
        status: "failed",
        artifact: null,
        error: `未知技能 "${skillId}"，可用技能: ${this.skills.map((s) => s.id).join(", ")}`,
      };
      console.log(`[${this.name}] 任务 ${taskId} 状态: failed（未知技能）`);
      res.end(JSON.stringify(result, null, 2));
      return;
    }

    console.log(`[${this.name}] 任务 ${taskId} 状态: working（执行技能 ${skill.id}）`);
    try {
      const artifactText = skill.handle((match?.[2] ?? "").trim());
      const result: A2ATaskResult = {
        kind: "task_result",
        id: taskId,
        agentName: this.name,
        status: "completed",
        artifact: { kind: "text", text: artifactText },
      };
      console.log(`[${this.name}] 任务 ${taskId} 状态: completed`);
      res.end(JSON.stringify(result, null, 2));
    } catch (err) {
      const result: A2ATaskResult = {
        kind: "task_result",
        id: taskId,
        agentName: this.name,
        status: "failed",
        artifact: null,
        error: err instanceof Error ? err.message : String(err),
      };
      console.log(`[${this.name}] 任务 ${taskId} 状态: failed`);
      res.end(JSON.stringify(result, null, 2));
    }
  }

  // ---------------- 客户端半身 ----------------

  /** 代理发现：读取对方 Agent Card，了解其能力 */
  async discoverAgent(agentUrl: string): Promise<AgentCard> {
    const response = await fetch(`${agentUrl}/.well-known/agent.json`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text().catch(() => "")}`);
    }
    const raw: unknown = await response.json();
    if (!isAgentCard(raw)) {
      throw new Error("响应不是合法的 Agent Card");
    }
    return raw;
  }

  /** 对等通信：向另一个 Agent 发送任务 */
  async sendTask(agentUrl: string, text: string): Promise<A2ATaskResult> {
    const message: TaskMessage = { role: "user", parts: [{ kind: "text", text }] };
    const response = await fetch(`${agentUrl}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text().catch(() => "")}`);
    }
    const raw: unknown = await response.json();
    if (!isTaskResult(raw)) {
      throw new Error("响应不是合法的 task_result");
    }
    return raw;
  }
}

// ============================================================
// 演示：研究员 ↔ 撰写员 两个智能体点对点协作（对应原书 10.3.3 Agent 网络）
// ============================================================

async function main(): Promise<void> {
  const researcher = new A2AAgent(
    "researcher",
    "负责搜索和分析资料的 Agent",
    [
      {
        id: "research",
        name: "研究",
        description: "研究指定主题，返回结构化发现",
        handle: (text) => {
          const topic = text || "未知主题";
          return JSON.stringify(
            {
              topic,
              findings: `关于「${topic}」的研究结果（教学演示，真实场景接入搜索/LLM）`,
              sources: ["来源1", "来源2", "来源3"],
            },
            null,
            2,
          );
        },
      },
    ],
    9381,
  );

  const writer = new A2AAgent(
    "writer",
    "负责根据研究结果撰写文章的 Agent",
    [
      {
        id: "write",
        name: "撰写",
        description: "根据研究结果撰写 Markdown 文章",
        handle: (text) => {
          // 尝试解析研究数据（对应原书 09_A2A_Network.py 的 writer）
          let topic = text;
          try {
            const data = JSON.parse(text) as Record<string, unknown>;
            if (typeof data["topic"] === "string") {
              topic = data["topic"];
            }
          } catch {
            // 不是 JSON 就把全文当作主题
          }
          return `# ${topic}\n\n基于研究结果撰写的文章内容（教学演示）...`;
        },
      },
    ],
    9382,
  );

  await researcher.start();
  await writer.start();
  try {
    console.log("=".repeat(64));
    console.log("A2A 演示：两个智能体点对点协作（研究员 → 撰写员）");
    console.log("=".repeat(64));

    // 1. 代理发现：通过 Agent Card 了解对方能力
    const card = await writer.discoverAgent("http://127.0.0.1:9381");
    console.log("\n[1] 撰写员发现研究员（GET /.well-known/agent.json）:");
    console.log(JSON.stringify(card, null, 2));

    // 2. 撰写员 → 研究员：发送 research 任务
    const researchResult = await writer.sendTask("http://127.0.0.1:9381", "research AI在医疗领域的应用");
    console.log("\n[2] 撰写员 → 研究员 任务完成，返回 task_result:");
    console.log(JSON.stringify(researchResult, null, 2));

    // 3. 研究员 → 撰写员：把研究结果作为任务发回（反向协作）
    const findings = researchResult.artifact?.text ?? "{}";
    const writeResult = await researcher.sendTask("http://127.0.0.1:9382", `write ${findings}`);
    console.log("\n[3] 研究员 → 撰写员 任务完成，返回 task_result:");
    console.log(JSON.stringify(writeResult, null, 2));

    // 4. 任务生命周期中的 failed 状态：未知技能
    const failedResult = await writer.sendTask("http://127.0.0.1:9381", "unknown_skill 测试未知技能");
    console.log("\n[4] 未知技能 → 任务 failed:");
    console.log(JSON.stringify(failedResult, null, 2));

    console.log("\n两个 Agent 互发演示完成。");
  } finally {
    await Promise.all([researcher.stop(), writer.stop()]);
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
