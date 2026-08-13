/**
 * 第 4 章：Plan-and-Solve 范式
 *
 * "三思而后行"：Planner 先把任务分解为编号子步骤，
 * Solver 逐个执行（可带工具），最后汇总为最终答案。
 * 核心逻辑在 src/agents/plan-solve.ts。
 *
 * 运行：npx tsx chapters/chapter04-classic-patterns/code/plan-solve.ts
 */
import {
  LlmClient,
  PlanSolveAgent,
  ToolRegistry,
  calculatorTool,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  const agent = new PlanSolveAgent(llm, {
    systemPrompt:
      "你是一个严谨的任务执行助手。按计划逐步执行任务，" +
      "需要精确计算时使用 calculator 工具，最后给出完整答案。",
    tools: new ToolRegistry().register(calculatorTool),
  });

  const result = await agent.run(
    "小明的妈妈买了 3 箱苹果，每箱 24 个。小明每天吃 2 个，爸爸每天吃 1 个。" +
      "这些苹果够他们吃多少天？还剩几个？",
  );

  console.log("===== 计划 =====");
  result.plan.forEach((p, i) => console.log(`${i + 1}. ${p}`));
  console.log("\n===== 逐步执行 =====");
  result.steps.forEach((s) => {
    console.log(`\n[步骤 ${s.index}] ${s.description}\n  → ${s.result}`);
  });
  console.log("\n===== 最终答案 =====");
  console.log(result.answer);
  console.log(`\n共消耗 ${result.totalTokens} tokens`);
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
