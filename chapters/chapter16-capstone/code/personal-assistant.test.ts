/**
 * 第 16 章：毕业设计示例测试（Mock 全流程，不联网、不依赖 API key）
 *
 * 覆盖毕业设计示例的完整链路：
 *   - 自我介绍 → save_memory 工具调用 → 记忆写入 JSON 文件；
 *   - 算术 → calculator 工具调用；
 *   - 笔记 → manage_notes 添加/列表；
 *   - 查资料 → search 工具（内置知识库）；
 *   - 多轮对话：历史被注入下一次请求（上下文组装）；
 *   - 长期记忆跨会话持久化（模拟重启）。
 *
 * 运行：npx vitest run chapters/chapter16-capstone
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReActAgent, ToolRegistry, calculatorTool } from "../../../src/index.js";
import {
  MemoryStore,
  MockLlm,
  PersonalAssistant,
  SYSTEM_PROMPT,
  notesTool,
  saveMemoryTool,
  searchTool,
} from "./personal-assistant.js";

let memoryDir: string;
let memoryFile: string;

beforeAll(async () => {
  memoryDir = await mkdtemp(join(tmpdir(), "pa-memory-"));
  memoryFile = join(memoryDir, "memory.json");
});

afterAll(async () => {
  await rm(memoryDir, { recursive: true, force: true }).catch(() => undefined);
});

function buildAssistant(llm: MockLlm, memory: MemoryStore): PersonalAssistant {
  const tools = new ToolRegistry().registerAll([
    calculatorTool,
    notesTool(),
    searchTool(),
    saveMemoryTool(memory),
  ]);
  const agent = new ReActAgent(llm, { systemPrompt: SYSTEM_PROMPT, tools, maxSteps: 6 });
  return new PersonalAssistant(agent, memory);
}

describe("PersonalAssistant（Mock 全流程）", () => {
  it("自我介绍触发 save_memory，记忆沉淀到 JSON 文件", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const llm = new MockLlm();
    const assistant = buildAssistant(llm, memory);

    const result = await assistant.chat("你好！我叫小明，从今天起请你当我的学习助理。");

    // 工具调用轨迹中应有 save_memory
    expect(
      result.steps.some((s) => s.toolCalls.some((c) => c.function.name === "save_memory")),
    ).toBe(true);
    // 内存中的记忆已更新
    expect(memory.get("name")).toBe("小明");
    // 最终回答确认已记住
    expect(result.answer).toContain("记住");
    // 记忆持久化到磁盘
    const raw = await readFile(memoryFile, "utf-8");
    const parsed = JSON.parse(raw) as { entries: Array<{ key: string; value: string }> };
    expect(parsed.entries).toEqual(expect.arrayContaining([expect.objectContaining({ key: "name", value: "小明" })]));
  });

  it("算术问题走 calculator 工具并给出精确结果", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const llm = new MockLlm();
    const assistant = buildAssistant(llm, memory);

    const result = await assistant.chat("帮我算一下：128 * 37 - 45 等于多少？");

    expect(
      result.steps.some((s) => s.toolCalls.some((c) => c.function.name === "calculator")),
    ).toBe(true);
    expect(result.answer).toContain("4691");
  });

  it("笔记工具：添加后可列出", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const llm = new MockLlm();
    const assistant = buildAssistant(llm, memory);

    const added = await assistant.chat("帮我记一条笔记：明天下午三点开组会，记得带周报。");
    expect(added.answer).toContain("组会");

    const listed = await assistant.chat("我有哪些笔记？");
    expect(listed.answer).toContain("组会");
    expect(
      listed.steps.some((s) => s.toolCalls.some((c) => c.function.name === "manage_notes")),
    ).toBe(true);
  });

  it("搜索工具返回内置知识库内容", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const llm = new MockLlm();
    const assistant = buildAssistant(llm, memory);

    const result = await assistant.chat("搜索一下：什么是 ReAct？");

    expect(result.steps.some((s) => s.toolCalls.some((c) => c.function.name === "search"))).toBe(true);
    expect(result.answer).toContain("ReAct");
    expect(result.answer).toContain("思考");
  });

  it("多轮对话：历史与记忆被注入下一次请求（上下文组装）", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const llm = new MockLlm();
    const assistant = buildAssistant(llm, memory);

    await assistant.chat("你好！我叫小明。");
    await assistant.chat("帮我算一下：2 + 3 等于多少？");

    // 第二轮请求中应包含 [长期记忆] 与 [近期对话] 两个注入小节
    const injectedRequest = llm.requests.find((r) => {
      const last = r.messages.at(-1);
      return last !== undefined && last.role === "user" && last.content.includes("[近期对话]");
    });
    expect(injectedRequest).toBeDefined();
    const composed = injectedRequest?.messages.at(-1)?.content ?? "";
    expect(composed).toContain("[长期记忆]");
    expect(composed).toContain("name：小明");
    expect(composed).toContain("[近期对话]");
    expect(composed).toContain("帮我算一下：2 + 3 等于多少？");
  });

  it("长期记忆跨会话持久化（模拟重启后仍记得用户）", async () => {
    const memory = await MemoryStore.load(memoryFile);
    await memory.clear();
    const session1 = buildAssistant(new MockLlm(), memory);
    await session1.chat("你好！我叫小明。");
    expect(memory.get("name")).toBe("小明");

    // 模拟重启：重新加载记忆文件，创建全新实例
    const memory2 = await MemoryStore.load(memoryFile);
    const session2 = buildAssistant(new MockLlm(), memory2);
    const result = await session2.chat("还记得我吗？");

    expect(result.answer).toContain("小明");
    expect(
      result.steps.some((s) => s.toolCalls.some((c) => c.function.name === "save_memory")),
    ).toBe(false); // 信息已在记忆中，不应重复写入
  });
});
