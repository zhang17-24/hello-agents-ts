/**
 * 第 4 章：Reflection 范式
 *
 * 先答题（Actor），再自我批评（Reflector），最后修订（Reviser）。
 * 适合写作、方案设计等对质量要求高的任务。
 * 核心逻辑在 src/agents/reflection.ts。
 *
 * 运行：npx tsx chapters/chapter04-classic-patterns/code/reflection.ts
 */
import {
  LlmClient,
  ReflectionAgent,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  const agent = new ReflectionAgent(llm, {
    systemPrompt:
      "你是一位资深产品经理，负责撰写清晰、有说服力的产品介绍文案。",
    reflectRounds: 2,
  });

  const result = await agent.run(
    "为一款面向程序员的 AI 代码审查助手写一段 100 字左右的产品介绍。",
  );

  result.rounds.forEach((round, i) => {
    console.log(`\n===== 第 ${i + 1} 轮 =====`);
    console.log(`【初稿】${round.draft}`);
    console.log(`【反思】${round.critique}`);
  });
  console.log("\n===== 最终答案 =====");
  console.log(result.answer);
  console.log(`\n共消耗 ${result.totalTokens} tokens`);
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
