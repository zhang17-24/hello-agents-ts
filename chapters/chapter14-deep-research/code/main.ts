/**
 * 第 14 章：自动化深度研究智能体 —— CLI 入口
 *
 * 运行方式：
 *   npx tsx chapters/chapter14-deep-research/code/main.ts --mock          # 无需 API Key 全流程实跑
 *   npx tsx chapters/chapter14-deep-research/code/main.ts --mock --topic "RAG 与长上下文的最新进展"
 *   npx tsx chapters/chapter14-deep-research/code/main.ts                  # 真实模式（.env + DuckDuckGo，免费）
 *   npx tsx chapters/chapter14-deep-research/code/main.ts --engine serpapi # 真实模式（.env 中的 SERPAPI_API_KEY）
 *   npx tsx chapters/chapter14-deep-research/code/main.ts --save reports/out.md  # 报告落盘（对应原书 NoteTool 的 workspace）
 *
 * 原书是 FastAPI + Vue3 的前后端应用（SSE 流式推送进度），
 * TS 版改为纯 CLI：进度走 onProgress 回调打印，报告默认输出到 stdout，
 * --save 落盘。SSE 那部分不是本章教学重点，README 14.5 有说明。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { MockLlmClient, mockSearchProvider } from "./mock-llm.js";
import { DeepResearchOrchestrator } from "./orchestrator.js";
import {
  duckduckgoSearch,
  SearchService,
  serpapiSearch,
} from "./search-tools.js";
import type { SearchProvider } from "./types.js";

const DEFAULT_TOPIC = "Datawhale 是一个什么样的组织？";

interface CliOptions {
  mock: boolean;
  topic: string;
  engine: "ddg" | "serpapi";
  concurrency: number;
  save?: string;
}

function printUsage(): void {
  console.log(`用法：npx tsx chapters/chapter14-deep-research/code/main.ts [选项]

选项：
  --mock               mock 模式：内置预设 LLM 与搜索结果，无需 API Key 完整实跑全流程
  --topic <主题>       研究主题（默认：「${DEFAULT_TOPIC}」）
  --engine <引擎>      真实模式搜索引擎：ddg（DuckDuckGo，免费，默认）| serpapi（需 API Key）
  --concurrency <N>    并行检索的最大并发数（默认：全部并行）
  --save <路径>        把最终报告保存为 Markdown 文件
  --help               显示本帮助`);
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    mock: false,
    topic: DEFAULT_TOPIC,
    engine: "ddg",
    concurrency: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--mock":
        options.mock = true;
        break;
      case "--topic":
        if (!next) throw new Error("--topic 需要一个值");
        options.topic = next;
        i++;
        break;
      case "--engine":
        if (next !== "ddg" && next !== "serpapi") {
          throw new Error("--engine 只支持 ddg 或 serpapi");
        }
        options.engine = next;
        i++;
        break;
      case "--concurrency": {
        const n = next === undefined ? NaN : Number(next);
        if (!Number.isInteger(n) || n < 1) {
          throw new Error("--concurrency 需要正整数");
        }
        options.concurrency = n;
        i++;
        break;
      }
      case "--save":
        if (!next) throw new Error("--save 需要一个路径");
        options.save = next;
        i++;
        break;
      case "--help":
        printUsage();
        process.exit(0);
      default:
        throw new Error(`未知参数：${arg ?? ""}（用 --help 查看用法）`);
    }
  }
  return options;
}

function saveReport(filePath: string, report: string): void {
  const target = resolve(process.cwd(), filePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, report, "utf8");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  let llm: LlmClient;
  let provider: SearchProvider;

  if (args.mock) {
    console.log("=== 自动化深度研究智能体（mock 模式）===");
    console.log("== 预设 LLM 回复与搜索结果，无需 API Key，完整走通五阶段流程 ==\n");
    if (args.topic !== DEFAULT_TOPIC) {
      console.log(
        `提示：mock 的预设来源内容围绕「${DEFAULT_TOPIC}」编写，` +
          "自定义主题时报告结构与标题会自适应，但来源内容仍为预设。\n",
      );
    }
    llm = new MockLlmClient();
    provider = mockSearchProvider;
  } else {
    console.log("=== 自动化深度研究智能体（真实模式）===\n");
    loadEnvFile();
    llm = new LlmClient(configFromEnv());
    provider = args.engine === "serpapi" ? serpapiSearch : duckduckgoSearch;
    console.log(`搜索引擎：${args.engine === "serpapi" ? "SerpApi" : "DuckDuckGo（免费）"}\n`);
  }

  const search = new SearchService(provider);
  const orchestrator = new DeepResearchOrchestrator(llm, search, {
    concurrency: args.concurrency,
    onProgress: (message) => console.log(message),
  });

  const outcome = await orchestrator.research(args.topic);

  console.log("\n" + "=".repeat(56));
  console.log("最终报告");
  console.log("=".repeat(56) + "\n");
  console.log(outcome.report);

  if (args.save) {
    saveReport(args.save, outcome.report);
    console.log(`\n报告已保存到：${resolve(process.cwd(), args.save)}`);
  }
}

main().catch((err) => {
  console.error("运行失败：", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
