/**
 * 第 4 章：函数调用式 ReAct（现代实现）
 *
 * 与 react-prompt.ts 的提示词式 ReAct 形成对照：
 * 不再用正则解析模型文本，而是使用 OpenAI 兼容协议的
 * function calling 能力，由模型直接发起结构化的工具调用。
 * 循环逻辑封装在 src/agents/react-agent.ts 中。
 *
 * 运行：npx tsx chapters/chapter04-classic-patterns/code/react.ts
 */
import {
  LlmClient,
  ReActAgent,
  ToolRegistry,
  calculatorTool,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import { searchTool } from "./search.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  const tools = new ToolRegistry().registerAll([calculatorTool, searchTool]);

  const agent = new ReActAgent(llm, {
    systemPrompt:
      "你是一个乐于助人的智能助手，擅长回答需要精确计算或最新信息的问题。" +
      "当需要算术运算时调用 calculator 工具；当需要最新事实时调用 search 工具。",
    tools,
    maxSteps: 8,
  });

  const result = await agent.run(
    "2024 年巴黎奥运会的中国金牌数是多少？比上届东京奥运会多还是少？",
  );

  console.log("\n===== 最终答案 =====");
  console.log(result.answer);
  console.log("\n===== 执行轨迹 =====");
  result.steps.forEach((step, i) => {
    console.log(`\n[第 ${i + 1} 轮]`);
    if (step.thought) console.log(`思考：${step.thought}`);
    for (const call of step.toolCalls) {
      console.log(`工具调用：${call.function.name}(${call.function.arguments})`);
    }
  });
  console.log(`\n共消耗 ${result.totalTokens} tokens`);
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
