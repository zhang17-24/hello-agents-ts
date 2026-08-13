/**
 * 第 7 章：综合演示（对应原书 my_main.py）
 *
 * 组装本章所有自定义组件：
 *   MySimpleAgent（自定义 Agent）+ myCalculatorTool + myAdvancedSearchTool
 * 演示多轮对话记忆与 [TOOL_CALL:...] 工具调用语法。
 *
 * 运行：npx tsx chapters/chapter07-your-own-framework/code/my-main.ts
 */
import {
  LlmClient,
  ToolRegistry,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import { MySimpleAgent } from "./my-simple-agent.js";
import { myCalculatorTool } from "./my-calculator-tool.js";
import { myAdvancedSearchTool } from "./my-advanced-search.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  const tools = new ToolRegistry().registerAll([myCalculatorTool, myAdvancedSearchTool]);

  const agent = new MySimpleAgent(llm, {
    name: "小助手",
    systemPrompt: "你是一个乐于助人的中文助手，回答简洁友好。",
    tools,
  });

  // 第一轮：触发工具调用（计算）
  console.log("\n========== 第一轮：算术 ==========");
  await agent.run("请帮我计算 12345 * 6789 的结果");

  // 第二轮：多轮记忆验证（不调用工具，但要记得上一轮）
  console.log("\n========== 第二轮：多轮记忆 ==========");
  await agent.run("我刚才让你计算了什么？");

  // 第三轮：搜索工具（未配置搜索密钥时工具会给出指引，Agent 应能解释）
  console.log("\n========== 第三轮：搜索 ==========");
  await agent.run("帮我搜索一下今天的新闻头条");
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
