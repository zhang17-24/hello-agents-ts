/**
 * 第 1 章：第一个智能体（对应原书 FirstAgentTest.py 的 TS 移植）
 *
 * 原书 FirstAgentTest.py 是一个带工具的完整「旅行助手」循环。
 * 本章先把它化简为最小可运行的 Agent 骨架——无工具、一轮对话：
 *
 *   大脑（LLM）+ 角色（系统提示词）+ 一个用户问题 → 流式回复
 *
 * 完整循环的 mock 演示见同目录 agent-loop-mock.ts（无需 API key），
 * 真实实现见第 4 章 react-prompt.ts。
 *
 * 需要 .env 配置（见 README「环境准备」），运行：
 *   npx tsx chapters/chapter01-first-agent/code/first-agent.ts
 */
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import type { ChatMessage } from "../../../src/index.js";

/**
 * 最简 Agent：给 LLM 装上「角色」和「任务」，完成一轮对话。
 * 这个函数就是一切 Agent 的骨架——后面章节的 ReAct、Plan-and-Solve
 * 等复杂 Agent，本质都是在它外面包上循环、记忆与工具。
 * （核心库的 SimpleAgent 正是把这个模式封装成了类，见 simple-agent-roles.ts）
 */
async function runAgentOnce(
  llm: LlmClient,
  systemPrompt: string,
  question: string,
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt }, // 系统提示词：定义角色与行为准则
    { role: "user", content: question }, // 用户任务
  ];
  const res = await llm.chatStream({ messages }, (delta) => {
    process.stdout.write(delta); // 流式输出：打字机效果
  });
  return res.choices[0]?.message.content ?? "";
}

async function main() {
  loadEnvFile(); // 读取 .env（不存在则静默跳过，configFromEnv 会给出明确报错）
  const llm = new LlmClient(configFromEnv()); // 智能体的「大脑」

  const question = "什么是智能体？请用一句话回答，再举一个生活中的例子。";

  console.log(`你: ${question}\n`);
  console.log("智能体: ");
  const answer = await runAgentOnce(
    llm,
    "你是一个友好的中文智能助手，回答简洁、准确。",
    question,
  );
  process.stdout.write("\n");
  console.log(`\n（回复共 ${answer.length} 字）`);
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
