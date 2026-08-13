/**
 * 第 1 章：用 SimpleAgent 演示「系统提示词定义角色」
 *
 * 同一个问题、同一个模型，只换系统提示词，得到两种截然不同的回答。
 * 系统提示词是智能体一切行为的出发点——角色、语气、输出格式、行为
 * 准则都由它决定，这也是「智能体与 LLM 的区别」中最直观的一点：
 * LLM 是通才大脑，系统提示词把它「塑形」成特定的智能体。
 *
 * 需要 .env 配置（见 README「环境准备」），运行：
 *   npx tsx chapters/chapter01-first-agent/code/simple-agent-roles.ts
 */
import {
  LlmClient,
  SimpleAgent,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  const question = "为什么天空是蓝色的？";

  const agents = [
    {
      name: "物理学家",
      agent: new SimpleAgent(llm, {
        systemPrompt:
          "你是一位严谨的物理学家。回答必须基于科学原理（瑞利散射等），" +
          "使用专业但易懂的语言，不要开玩笑，结尾给出一个可验证的小实验。",
        temperature: 0.2, // 低温：严肃任务需要稳定、准确的输出
      }),
    },
    {
      name: "脱口秀演员",
      agent: new SimpleAgent(llm, {
        systemPrompt:
          "你是一位脱口秀演员。先用一个不超过 20 字的段子开场，再用幽默夸张" +
          "的方式解释科学道理，让观众在笑声中记住知识点。",
        temperature: 0.9, // 高温：创作任务需要随机性与多样性
      }),
    },
  ];

  for (const { name, agent } of agents) {
    console.log(`\n===== ${name} =====`);
    const { answer, totalTokens } = await agent.run(question);
    console.log(answer);
    console.log(`（tokens: ${totalTokens}）`);
  }
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
