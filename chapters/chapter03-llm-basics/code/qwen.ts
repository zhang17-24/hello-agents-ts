/**
 * 第 3 章：调用通义千问 Qwen（对应原书 Qwen.py 的 TS 移植）
 *
 * 原书在本地用 transformers 加载 Qwen1.5-0.5B 模型；
 * TS 版通过 OpenAI 兼容 API 调用 Qwen（阿里云 DashScope 或本地
 * 部署的 vLLM/Ollama，改 .env 的 OPENAI_BASE_URL 即可）。
 *
 * 本地部署（可选）：Ollama 拉取 qwen2.5 后，
 *   OPENAI_BASE_URL=http://localhost:11434/v1
 *   OPENAI_MODEL=qwen2.5
 *
 * 运行：npx tsx chapters/chapter03-llm-basics/code/qwen.ts
 */
import {
  LlmClient,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());

  // 准备对话输入（与原书一致）
  const messages = [
    { role: "system" as const, content: "You are a helpful assistant." },
    { role: "user" as const, content: "你好，请介绍你自己。" },
  ];

  console.log("--- 模型回答（流式）---");
  let full = "";
  await llm.chatStream({ messages, maxTokens: 512 }, (delta) => {
    process.stdout.write(delta);
    full += delta;
  });
  process.stdout.write("\n");
  console.log(`\n--- 共生成 ${full.length} 个字符 ---`);
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
