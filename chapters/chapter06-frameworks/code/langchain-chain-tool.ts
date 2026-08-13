/**
 * 6.4.2 LangChain.js 核心概念：Chain / Tool / Agent
 *
 * 原书对应：第六章框架部分（Python 版 LangChain 概念在全书多次出现，
 * 本文件把 TS 生态 LangChain.js 的三个核心抽象各给一个最小示例）。
 *
 * 依赖：@langchain/openai + @langchain/core + zod（见 code/package.json）
 * 运行：cd code && npm install && cp .env.example .env（填 key）
 *       npx tsx langchain-chain-tool.ts
 */
import { config } from "dotenv";
import { ChatOpenAI } from "@langchain/openai";
import {
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { PromptTemplate } from "@langchain/core/prompts";
import { tool } from "@langchain/core/tools";
import { z } from "zod";

config(); // 读取 .env

const llm = new ChatOpenAI({
  modelName: process.env["LLM_MODEL_ID"] ?? "gpt-4o-mini",
  apiKey: process.env["LLM_API_KEY"],
  configuration: { baseURL: process.env["LLM_BASE_URL"] },
  temperature: 0,
});

/* ============================================================
 * 一、Chain：提示词模板 + LCEL 管道
 * LangChain 的“链”把步骤串成管道：PromptTemplate → LLM。
 * `pipe()` 是 LCEL（LangChain Expression Language）的组合符。
 * ============================================================ */
async function demoChain(): Promise<void> {
  const prompt = PromptTemplate.fromTemplate(
    "用一句话介绍{topic}，并列出它的三个关键特点。",
  );
  const chain = prompt.pipe(llm);
  const result = await chain.invoke({ topic: "大语言模型" });
  console.log("【Chain】", result.content, "\n");
}

/* ============================================================
 * 二、Tool：工具 = 函数 + 名称/描述 + zod Schema
 * LLM 不擅长精确算术：把计算交给确定性代码。
 * ============================================================ */
const calculatorTool = tool(
  async ({ expression }: { expression: string }): Promise<string> => {
    // 只允许数字与四则运算符号，避免任意代码执行
    if (!/^[\d+\-*/().\s]+$/.test(expression)) {
      return `Error: 非法表达式 "${expression}"（只支持数字与 + - * / 括号）`;
    }
    try {
      // eslint-disable-next-line no-new-func
      const value = new Function(`return (${expression})`)() as number;
      return String(value);
    } catch {
      return `Error: 无法计算 "${expression}"`;
    }
  },
  {
    name: "calculator",
    description: "四则运算计算器。当需要精确算术时使用，输入如 2+3*4。",
    schema: z.object({ expression: z.string() }),
  },
);

/* ============================================================
 * 三、Agent：bindTools + 最小 Agent 循环
 * 框架的“智能体”本质上就是第四章的 ReAct 循环：
 * bindTools 把工具的 JSON Schema 交给模型 → 模型发起 tool_calls
 * → 执行工具 → ToolMessage 回填 → 循环，直到模型给出最终回答。
 * （LangChain 0.3 提供 AgentExecutor / 1.x 提供 createAgent 开箱即用，
 *   这里手写循环是为了看清内部机制。）
 * ============================================================ */
async function demoAgent(question: string): Promise<void> {
  const systemPrompt =
    "你是乐于助人的助手。需要精确计算时调用 calculator 工具；" +
    "无法调用工具时请直接回答。";
  const modelWithTools = llm.bindTools([calculatorTool]);
  const messages: BaseMessage[] = [
    new SystemMessage(systemPrompt),
    new HumanMessage(question),
  ];

  const maxSteps = 5;
  for (let step = 0; step < maxSteps; step++) {
    const response = await modelWithTools.invoke(messages);
    const toolCalls = response.tool_calls ?? [];
    if (toolCalls.length === 0) {
      console.log("【Agent】最终回答:", response.content, "\n");
      return;
    }
    messages.push(response); // assistant 消息（含 tool_calls）
    for (const call of toolCalls) {
      console.log(`【Agent】第 ${step + 1} 轮 调用工具 ${call.name}:`, call.args);
      const result = await calculatorTool.invoke(call.args);
      messages.push(
        new ToolMessage({
          content: result,
          tool_call_id: call.id ?? `${call.name}-${step}`,
        }),
      );
    }
  }
  console.log("【Agent】达到最大步数仍未收敛，最后一条消息：", messages.at(-1)?.content, "\n");
}

async function main(): Promise<void> {
  await demoChain();
  await demoAgent("小明买了 3 箱苹果每箱 24 个，每天吃 2 个，能吃多少天？");
}

main().catch((error: unknown) => {
  console.error("运行失败（请检查 .env 中的 LLM_API_KEY）：", error);
  process.exit(1);
});
