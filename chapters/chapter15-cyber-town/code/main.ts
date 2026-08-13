/**
 * 第 15 章 CLI 入口：文本模式赛博小镇
 *
 * 原书用 Godot 游戏引擎做可视化 + FastAPI 后端；TS 版改为终端文本模式：
 * 每天输出居民的计划、行动、背景台词、对话与好感度变化。
 *
 * 运行：
 *   MOCK_LLM=1 npx tsx chapters/chapter15-cyber-town/code/main.ts --days 2   # mock 模式（无需 Key）
 *   npx tsx chapters/chapter15-cyber-town/code/main.ts --days 2 --seed 7     # 真实 LLM（需 .env）
 *
 * 无 .env（OPENAI_API_KEY 等）时自动进入 mock 模式。
 */
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { Town, TIME_SLOTS, DEFAULT_RESIDENTS } from "./town.js";
import type { TownEvent, TownSummary } from "./types.js";

function parseArgs(argv: string[]): { days: number; seed: number } {
  let days = 2;
  let seed = 42;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--days" && argv[i + 1] !== undefined) {
      const n = Number(argv[i + 1]);
      if (Number.isInteger(n) && n > 0) days = n;
      i++;
    } else if (arg === "--seed" && argv[i + 1] !== undefined) {
      const n = Number(argv[i + 1]);
      if (Number.isInteger(n)) seed = n;
      i++;
    }
  }
  return { days, seed };
}

function renderSummary(summary: TownSummary): void {
  console.log(`\n  ── 第 ${summary.day} 天结束 ──`);
  console.log("  [好感度矩阵]");
  for (const rel of summary.relations) {
    console.log(
      `    ${rel.judgeId} → ${rel.targetId}：${rel.score}/100（${rel.level}，互动 ${rel.interactions} 次）`,
    );
  }
  console.log("  [记忆概况]");
  for (const m of summary.memories) {
    console.log(
      `    ${m.residentId}：感知 ${m.perceptual} / 工作 ${m.working} / 长期 ${m.longTerm}`,
    );
    for (const note of m.notable) {
      console.log(`      · ${note}`);
    }
  }
}

function render(event: TownEvent): void {
  switch (event.kind) {
    case "system":
      console.log(event.message);
      break;
    case "day":
      console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n 第 ${event.day} 天\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
      break;
    case "slot":
      console.log(`\n【${event.slot.label} ${event.slot.hour}】${event.slot.context}`);
      break;
    case "plan":
      console.log(`  [计划] ${event.residentId}：${event.plan.map((p) => `${p.time} ${p.activity}`).join(" | ")}`);
      break;
    case "action":
      console.log(`  [行动] ${event.residentId}：${event.action}`);
      break;
    case "background":
      for (const [name, line] of Object.entries(event.lines)) {
        console.log(`  [背景] ${name}：${line}`);
      }
      break;
    case "dialogue":
      console.log(
        `  [对话] ${event.speakerId} ↔ ${event.listenerId}（回复前检索记忆 ${event.retrievedCount} 条）`,
      );
      console.log(`    ${event.speakerId}：${event.speakerLine}`);
      console.log(`    ${event.listenerId}：${event.listenerLine}`);
      break;
    case "affinity": {
      const u = event.update;
      const sign = u.change > 0 ? "+" : "";
      console.log(
        `  [好感] ${u.judgeId}→${u.speakerId} ${sign}${u.change}（${u.reason}），当前 ${Math.round(u.newScore)}/100（${u.newLevel}）`,
      );
      break;
    }
    case "consolidate":
      console.log(
        `  [沉淀] ${event.residentId} 新增长期记忆 ${event.newLongTermCount} 条，共 ${event.total} 条`,
      );
      break;
    case "summary":
      renderSummary(event.summary);
      break;
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const { days, seed } = parseArgs(process.argv.slice(2));

  // mock 模式：显式 MOCK_LLM=1，或缺少任一 OpenAI 兼容配置
  const mock =
    process.env.MOCK_LLM === "1" ||
    !process.env.OPENAI_API_KEY ||
    !process.env.OPENAI_BASE_URL ||
    !process.env.OPENAI_MODEL;
  const llm = mock ? null : new LlmClient(configFromEnv());

  console.log("=".repeat(58));
  console.log(" 赛博小镇 · 文本模式多智能体模拟（TypeScript 版）");
  console.log("=".repeat(58));
  console.log(` 模式：${llm ? `真实 LLM（${llm.config.model}）` : "mock（内置脚本回复，无需 API Key）"}`);
  console.log(` 居民：${DEFAULT_RESIDENTS.map((r) => `${r.name}(${r.role})`).join("、")}`);
  console.log(
    ` 时间：每天 ${TIME_SLOTS.length} 个时段（${TIME_SLOTS.map((s) => `${s.hour} ${s.label}`).join(" / ")}）`,
  );
  console.log(` 参数：--days ${days} --seed ${seed}`);
  console.log("=".repeat(58));

  const town = new Town({ llm, seed });
  await town.runDays(days, render);
  console.log("\n模拟结束。");
}

main().catch((err: unknown) => {
  console.error("运行失败：", err);
  process.exit(1);
});
