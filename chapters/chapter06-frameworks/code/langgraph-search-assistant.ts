/**
 * 6.5 LangGraph：三步问答助手（理解 → 搜索 → 回答）
 *
 * 原书对应：code/chapter6/Langgraph/Dialogue_System.py
 * （Python langgraph + Tavily）。LangGraph.js（@langchain/langgraph）
 * 是官方 JS 移植，图编排 API 与 Python 版一一对应：
 *   状态（Annotation.Root）→ 节点（addNode）→ 边（addEdge）
 *
 * 与原书的差异：Tavily 客户端改用原生 fetch 直接调用 REST API，
 * 少装一个依赖；未配置 TAVILY_API_KEY 时自动降级为「模拟搜索结果」，
 * 保证无搜索 Key 也能完整演示图流程。
 *
 * 运行：cd code && npm install && cp .env.example .env（填 key）
 *       npx tsx langgraph-search-assistant.ts
 */
import { config } from "dotenv";
import { createInterface } from "node:readline/promises";
import { ChatOpenAI } from "@langchain/openai";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

config(); // 读取 .env

const llm = new ChatOpenAI({
  modelName: process.env["LLM_MODEL_ID"] ?? "gpt-4o-mini",
  apiKey: process.env["LLM_API_KEY"],
  configuration: { baseURL: process.env["LLM_BASE_URL"] },
  temperature: 0.7,
});

/* ============================================================
 * 1. 全局状态：贯穿所有节点的共享数据结构
 * ============================================================ */
const SearchState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (left, right) => left.concat(right),
    default: () => [],
  }),
  userQuery: Annotation<string>({ default: () => "" }), // LLM 理解后的需求总结
  searchQuery: Annotation<string>({ default: () => "" }), // 优化后的搜索关键词
  searchResults: Annotation<string>({ default: () => "" }), // 搜索结果
  finalAnswer: Annotation<string>({ default: () => "" }), // 最终答案
  step: Annotation<string>({ default: () => "init" }), // 标记当前步骤
});

type SearchStateType = typeof SearchState;

/* ============================================================
 * 2. 节点一：理解用户查询，生成搜索关键词
 * ============================================================ */
async function understandQueryNode(
  state: SearchStateType,
): Promise<Partial<SearchStateType>> {
  const last = state.messages.at(-1);
  const userMessage = last?.content ?? "";

  const understandPrompt = `分析用户的查询："${userMessage}"
请完成两个任务：
1. 简洁总结用户想要了解什么
2. 生成最适合搜索引擎的关键词（中英文均可，要精准）

格式：
理解：[用户需求总结]
搜索词：[最佳搜索关键词]`;

  const response = await llm.invoke([new SystemMessage(understandPrompt)]);
  const responseText = response.content;

  let searchQuery = userMessage; // 默认使用原始查询
  if (responseText.includes("搜索词：")) {
    searchQuery = responseText.split("搜索词：")[1]?.trim() ?? userMessage;
  }

  console.log(`🧠 理解阶段: ${responseText}`);
  return {
    userQuery: responseText,
    searchQuery,
    step: "understood",
    messages: [new AIMessage(`我将为您搜索：${searchQuery}`)],
  };
}

/* ============================================================
 * 3. 节点二：搜索（Tavily REST API；无 Key 时降级为模拟搜索）
 * ============================================================ */
interface TavilyResult {
  title: string;
  url: string;
  content: string;
}

async function searchWithTavily(query: string): Promise<string> {
  const apiKey = process.env["TAVILY_API_KEY"];
  if (apiKey === undefined || apiKey === "") {
    return `（模拟搜索结果——未配置 TAVILY_API_KEY，请配置后获得真实搜索）
1. 模拟结果一：与「${query}」相关的示例摘要……
2. 模拟结果二：更多与「${query}」相关的示例摘要……`;
  }
  try {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: true,
      }),
    });
    const data = (await response.json()) as {
      answer?: string;
      results?: TavilyResult[];
    };
    const answer = data.answer !== undefined ? `综合答案：${data.answer}\n` : "";
    const items = (data.results ?? [])
      .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.content}`)
      .join("\n");
    return answer + items;
  } catch (error) {
    return `搜索失败：${String(error)}`;
  }
}

async function searchNode(
  state: SearchStateType,
): Promise<Partial<SearchStateType>> {
  console.log(`🔍 正在搜索: ${state.searchQuery}`);
  const searchResults = await searchWithTavily(state.searchQuery);

  if (searchResults.startsWith("搜索失败")) {
    return {
      searchResults,
      step: "search_failed",
      messages: [new AIMessage("❌ 搜索遇到问题，将基于模型自身知识回答...")],
    };
  }
  console.log("✅ 搜索完成！正在整理答案...");
  return {
    searchResults,
    step: "searched",
    messages: [new AIMessage("✅ 搜索完成！正在整理答案...")],
  };
}

/* ============================================================
 * 4. 节点三：基于搜索结果（或自身知识）生成最终答案
 * ============================================================ */
async function generateAnswerNode(
  state: SearchStateType,
): Promise<Partial<SearchStateType>> {
  let prompt: string;
  if (state.step === "search_failed") {
    // 回退策略：基于 LLM 自身知识回答，并告知用户
    prompt = `搜索API暂时不可用，请基于您的知识回答用户的问题：
用户问题：${state.userQuery}
请说明这是基于自身知识的回答。`;
  } else {
    prompt = `基于以下搜索结果为用户提供完整、准确的答案：
用户问题：${state.userQuery}
搜索结果：
${state.searchResults}
请综合搜索结果，提供准确、有用的回答。`;
  }

  const response = await llm.invoke([new SystemMessage(prompt)]);
  console.log(`💡 最终回答:\n${response.content}`);
  return {
    finalAnswer: response.content,
    step: "completed",
    messages: [new AIMessage(response.content)],
  };
}

/* ============================================================
 * 5. 构建图：节点 + 边组装成工作流（理解 → 搜索 → 回答）
 * ============================================================ */
function createSearchAssistant() {
  const workflow = new StateGraph(SearchState)
    .addNode("understand", understandQueryNode)
    .addNode("search", searchNode)
    .addNode("answer", generateAnswerNode)
    .addEdge(START, "understand")
    .addEdge("understand", "search")
    .addEdge("search", "answer")
    .addEdge("answer", END);
  return workflow.compile();
}

async function main(): Promise<void> {
  const app = createSearchAssistant();
  console.log("🔍 智能搜索助手启动！");
  console.log("（输入 'quit' 退出）\n");

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  while (true) {
    const question = await readline.question("🤔 您想了解什么: ");
    if (question.toLowerCase() === "quit") break;
    console.log("=".repeat(60));

    const state = await app.invoke({ messages: [new HumanMessage(question)] });
    console.log(`\n最终状态：step=${state.step}`);
    console.log("=".repeat(60));
  }
  readline.close();
}

main().catch((error: unknown) => {
  console.error("运行失败（请检查 .env 中的 LLM_API_KEY）：", error);
  process.exit(1);
});
