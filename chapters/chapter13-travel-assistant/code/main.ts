/**
 * 第 13 章：智能旅行助手 CLI 入口
 *
 * 原书是 Vue3 + FastAPI 的前后端分离 Web 应用（表单 → HTTP → Agent → 地图可视化）。
 * TS 版把前端层替换为交互式命令行（node:readline），Agent 与工具层逻辑不变，
 * 架构分层在 README 中对照讲解。
 *
 * 运行方式：
 *   npx tsx chapters/chapter13-travel-assistant/code/main.ts            # 真实 LLM（需 .env）
 *   npx tsx chapters/chapter13-travel-assistant/code/main.ts --mock     # mock 模式（零 key 实跑）
 *   MOCK_LLM=1 npx tsx chapters/chapter13-travel-assistant/code/main.ts # 同上
 *
 * 可选命令行参数（跳过交互式提问）：
 *   --city 北京 --days 3 --start 2026-10-01 --preferences 历史文化,美食
 *   --budget 中等 --transportation 公共交通 --accommodation 经济型酒店
 */
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  LlmClient,
  LlmError,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import { TravelPlannerAgent } from "./agent.js";
import type { ChatTurn } from "./agent.js";
import { MockLlmClient } from "./mock-llm.js";
import {
  cloneTripPlan,
  computeBudget,
  createFallbackPlan,
  deleteAttraction,
  moveAttraction,
  validateTripRequest,
} from "./types.js";
import type { TripPlan, TripRequest } from "./types.js";

// ============ 参数解析 ============

interface CliArgs {
  mock: boolean;
  city?: string;
  days?: number;
  start?: string;
  preferences?: string;
  budget?: string;
  transportation?: string;
  accommodation?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { mock: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    const next = () => argv[++i];
    switch (a) {
      case "--mock": args.mock = true; break;
      case "--city": args.city = next(); break;
      case "--days": { const n = Number(next()); args.days = n; break; }
      case "--start": args.start = next(); break;
      case "--preferences": args.preferences = next(); break;
      case "--budget": args.budget = next(); break;
      case "--transportation": args.transportation = next(); break;
      case "--accommodation": args.accommodation = next(); break;
      default: break;
    }
  }
  return args;
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ============ 交互式提问 ============

type Readline = ReturnType<typeof createInterface>;

/**
 * 安全提问：当 stdin 是管道（如 echo "exit" | ...）或用户 Ctrl+D 时，
 * readline 会随 EOF 自动关闭。关闭后 question() 要么抛 ERR_USE_AFTER_CLOSE，
 * 要么永远不 settle（进程随之静默退出）。这里把提问与 close 事件赛跑：
 * 接口先关闭则返回 null（视为「无输入」），保证两种场景都优雅收尾。
 */
function askLine(rl: Readline, question: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onClose = () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };
    rl.once("close", onClose);
    rl.question(question)
      .then((line) => {
        if (!settled) {
          settled = true;
          resolve(line);
        }
      })
      .catch((err: unknown) => {
        if (settled) return;
        settled = true;
        if (err instanceof Error && err.message.includes("readline was closed")) resolve(null);
        else reject(err);
      })
      .finally(() => rl.off("close", onClose));
  });
}

async function ask(
  rl: Readline,
  question: string,
  defaultValue: string,
): Promise<string> {
  const answer = await askLine(rl, `${question}（默认：${defaultValue}）`);
  if (answer === null) return defaultValue;
  return answer.trim() || defaultValue;
}

async function collectRequest(
  rl: ReturnType<typeof createInterface>,
  args: CliArgs,
): Promise<TripRequest> {
  const mockHint = args.mock ? "（mock 模式预设内容以北京为例）" : "";
  const city = args.city ?? (await ask(rl, `目的地城市${mockHint}`, "北京"));
  const days = args.days ?? Number(await ask(rl, "旅行天数", "3"));
  const defaultStart = args.start ?? formatDate(new Date(Date.now() + 7 * 86_400_000));
  const start = args.start ?? (await ask(rl, "开始日期 YYYY-MM-DD", defaultStart));
  const computedEnd = formatDate(
    new Date(new Date(`${start}T00:00:00Z`).getTime() + (days - 1) * 86_400_000),
  );
  const end = args.start ? computedEnd : await ask(rl, "结束日期 YYYY-MM-DD", computedEnd);
  const preferences = (args.preferences ?? (await ask(rl, "旅行偏好（逗号分隔）", "历史文化")))
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const request: TripRequest = {
    city,
    startDate: start,
    endDate: end,
    travelDays: days,
    transportation: args.transportation ?? (await ask(rl, "交通方式", "公共交通")),
    accommodation: args.accommodation ?? (await ask(rl, "住宿类型", "经济型酒店")),
    preferences,
    budget: args.budget ?? (await ask(rl, "预算档位", "中等")),
  };
  return request;
}

// ============ 结果渲染（原书前端 Result.vue 的 CLI 化） ============

function renderTripPlan(plan: TripPlan): string {
  const budget = computeBudget(plan);
  const lines: string[] = [];
  lines.push(`✈️  ${plan.city} ${plan.days.length} 日游（${plan.start_date} ~ ${plan.end_date}）`);
  lines.push("");
  for (const day of plan.days) {
    lines.push(`【第 ${day.day_index + 1} 天 · ${day.date}】${day.description}`);
    for (const [i, a] of day.attractions.entries()) {
      lines.push(`  ${i + 1}. ${a.name}｜门票 ${a.ticket_price} 元｜建议游览 ${a.visit_duration} 分钟`);
      lines.push(`     ${a.description}`);
    }
    for (const m of day.meals) {
      lines.push(`  餐饮（${m.type}）：${m.name}，约 ${m.estimated_cost} 元`);
    }
    if (day.hotel) {
      lines.push(`  住宿：${day.hotel.name}（${day.hotel.price_range ?? ""}，约 ${day.hotel.estimated_cost} 元/晚）`);
    }
    lines.push("");
  }
  lines.push("💰 预算明细（确定性代码计算）");
  lines.push(`   景点门票：${budget.total_attractions} 元`);
  lines.push(`   酒店住宿：${budget.total_hotels} 元`);
  lines.push(`   餐饮费用：${budget.total_meals} 元`);
  lines.push(`   交通费用：${budget.total_transportation} 元`);
  lines.push(`   预估总计：${budget.total} 元`);
  lines.push("");
  if (plan.weather_info.length > 0) {
    lines.push("🌤  天气预报");
    for (const w of plan.weather_info) {
      lines.push(`   ${w.date}：白天 ${w.day_weather} ${w.day_temp}°C，夜间 ${w.night_weather} ${w.night_temp}°C`);
    }
    lines.push("");
  }
  lines.push(`💡 总体建议：${plan.overall_suggestions}`);
  return lines.join("\n");
}

function printResult(result: Awaited<ReturnType<TravelPlannerAgent["planTrip"]>>): void {
  console.log("\n===== Planner 生成的计划 =====");
  result.plan.forEach((p, i) => console.log(`${i + 1}. ${p}`));
  console.log("\n===== 逐步执行（含工具调用） =====");
  for (const s of result.steps) {
    console.log(`\n[步骤 ${s.index}] ${s.description}`);
    console.log(`  → ${s.result.slice(0, 400)}`);
  }
  if (result.usedFallback) {
    console.log("\n⚠️  LLM 输出无法解析为 JSON，已使用兜底计划。");
  }
  console.log(`\n===== 最终行程（${result.totalTokens} tokens） =====`);
  console.log(renderTripPlan(result.tripPlan));
}

// ============ 主流程 ============

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const useMock = args.mock || process.env.MOCK_LLM === "1";

  let llm: LlmClient | MockLlmClient;
  if (useMock) {
    console.log("🧪 Mock 模式：LLM 使用脚本化响应（零 API key），天气工具仍真实请求 wttr.in。");
    llm = new MockLlmClient();
  } else {
    loadEnvFile();
    try {
      llm = new LlmClient(configFromEnv());
    } catch {
      console.error("未检测到 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL 配置。");
      console.error("请在项目根目录创建 .env（参考 .env.example），或使用 --mock 模式体验完整流程：");
      console.error("  npx tsx chapters/chapter13-travel-assistant/code/main.ts --mock");
      process.exit(1);
    }
  }

  const rl = createInterface({ input, output });
  const request = await collectRequest(rl, args);
  const errors = validateTripRequest(request);
  if (errors.length > 0) {
    console.error("输入不合法：");
    for (const e of errors) console.error(`  - ${e}`);
    rl.close();
    process.exit(1);
  }

  const agent = new TravelPlannerAgent(llm);
  let currentPlan = createFallbackPlan(request);
  const history: ChatTurn[] = [];

  try {
    console.log("\n🚀 开始规划旅行…（Plan-and-Solve：先规划，再逐步执行）");
    const result = await agent.planTrip(request);
    currentPlan = result.tripPlan;
    history.push({
      question: `规划${request.city}${request.travelDays}日游`,
      answer: renderTripPlan(currentPlan),
    });
    printResult(result);
  } catch (err) {
    rl.close();
    if (err instanceof LlmError) {
      console.error(`\n❌ LLM 调用失败：${err.message}`);
      console.error("提示：可使用 --mock 模式体验完整流程，或检查 .env 配置与网络。");
    } else {
      console.error("\n❌ 规划失败：", err instanceof Error ? err.message : err);
    }
    process.exit(1);
  }

  // 多轮交互：用户提出调整要求 → 携带历史重新规划
  console.log("\n━━━ 多轮交互 ━━━");
  console.log("输入新的要求可调整行程（如「第三天轻松一点」「把预算控制在1000元内」）；");
  console.log("输入 edit 进入行程编辑演示（移动/删除景点）；输入 exit 退出。\n");
  while (true) {
    const line = await askLine(rl, "你：");
    if (line === null) break; // stdin 结束（管道 EOF / Ctrl+D）
    const cmd = line.trim();
    if (cmd === "exit" || cmd === "退出") break;
    if (cmd === "") continue;

    if (cmd === "edit") {
      demoEdit(currentPlan, rl);
      continue;
    }

    try {
      const result = await agent.planTrip(request, history);
      currentPlan = result.tripPlan;
      history.push({ question: cmd, answer: renderTripPlan(currentPlan) });
      if (result.usedFallback) {
        console.log("⚠️  本轮 LLM 输出解析失败，已使用兜底计划。");
      }
      console.log(renderTripPlan(currentPlan));
    } catch (err) {
      console.error("本轮规划失败：", err instanceof Error ? err.message : err);
    }
  }
  rl.close();
  console.log("旅途愉快！✈️");
}

/**
 * 行程编辑演示：对应原书 13.6.3 前端编辑功能。
 * 前端是点按钮，CLI 是输命令；底层都是 moveAttraction / deleteAttraction 纯函数。
 */
async function demoEdit(
  plan: TripPlan,
  rl: ReturnType<typeof createInterface>,
): Promise<void> {
  const working = cloneTripPlan(plan); // 深拷贝：先改副本，确认后再保存
  console.log("\n（编辑的是行程副本，输入 save 保存 / cancel 放弃）");
  console.log("命令：up <天> <景点序号> | down <天> <景点序号> | del <天> <景点序号>");
  while (true) {
    const lineRaw = await askLine(rl, "edit> ");
    if (lineRaw === null) break; // stdin 结束
    const line = lineRaw.trim();
    if (line === "save") {
      Object.assign(plan, working); // 保存：把编辑结果写回当前行程
      console.log("已保存。");
      break;
    }
    if (line === "cancel") {
      console.log("已放弃修改。");
      break;
    }
    const parts = line.split(/\s+/);
    const op = parts[0];
    const dayIndex = Number(parts[1]) - 1;
    const attrIndex = Number(parts[2]) - 1;
    if (!["up", "down", "del"].includes(op ?? "") || !Number.isInteger(dayIndex) || !Number.isInteger(attrIndex)) {
      console.log("用法：up/down/del <第几天> <第几个景点>，如「del 2 1」删除第 2 天第 1 个景点");
      continue;
    }
    let ok = false;
    if (op === "up") ok = moveAttraction(working, dayIndex, attrIndex, "up");
    else if (op === "down") ok = moveAttraction(working, dayIndex, attrIndex, "down");
    else ok = deleteAttraction(working, dayIndex, attrIndex);
    console.log(ok ? "已执行。" : "序号越界，未执行。");
    console.log(renderTripPlan(working));
  }
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
