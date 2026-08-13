/**
 * 第 7 章：自定义 LLM Provider（对应原书 my_llm.py）
 *
 * 展示如何基于核心库的 LlmClient 扩展出特定服务商的客户端：
 * 封装该服务商的默认配置（baseUrl / 默认模型 / 密钥环境变量名），
 * 业务代码只需要 new ModelScopeLlm() 一行。
 *
 * 运行：npx tsx chapters/chapter07-your-own-framework/code/my-llm.ts
 */
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import type { LlmConfig } from "../../../src/index.js";

/** ModelScope（魔搭）推理服务客户端 */
export class ModelScopeLlm extends LlmClient {
  constructor(overrides: Partial<LlmConfig> = {}) {
    const apiKey = process.env.MODELSCOPE_API_KEY;
    if (!apiKey) {
      throw new Error("ModelScope API key 未配置：请设置 MODELSCOPE_API_KEY 环境变量");
    }
    super({
      baseUrl: "https://api-inference.modelscope.cn/v1/",
      apiKey,
      model: "Qwen/Qwen2.5-72B-Instruct",
      ...overrides,
    });
  }
}

/** 从 .env 的 OPENAI_* 变量构建默认客户端（DeepSeek/Qwen/GLM/OpenAI 通用） */
export function createDefaultLlm(): LlmClient {
  return new LlmClient(configFromEnv());
}

async function main() {
  loadEnvFile();
  const llm = createDefaultLlm();

  console.log(`模型：${llm.config.model}`);
  console.log("--- 流式响应 ---");
  await llm.chatStream(
    { messages: [{ role: "user", content: "你好，请用一句话介绍你自己。" }] },
    (delta) => process.stdout.write(delta),
  );
  process.stdout.write("\n");
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
