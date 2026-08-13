/**
 * 第 14 章：研究编排器（对应原书 backend/src/agent.py 的 DeepResearchAgent）
 *
 * 五阶段流水线：
 *   1. 问题澄清：ClarifierAgent 把宽泛主题改写为聚焦问题 + 子问题
 *   2. 生成检索计划：PlannerAgent 输出 3-5 个 TODO（title/intent/query）
 *   3. 并行检索：每个 TODO 一个 SearcherAgent（ReAct + web_search），
 *      Promise.all 并行执行（原书用线程池，TS 用 Promise 并发）
 *   4. 综合去重：跨任务合并来源、按 URL 去重（交叉验证的数据基础）
 *   5. 写报告：WriterAgent 生成报告主体，编排器确定性追加参考文献
 *
 * 参考文献由代码生成而非 LLM 生成——这是本章「输出质量保障」的核心手段：
 * 引用编号与真实来源严格一致，LLM 幻觉不出参考文献。
 */
import { LlmClient } from "../../../src/index.js";
import {
  ClarifierAgent,
  PlannerAgent,
  SearcherAgent,
  WriterAgent,
} from "./agents.js";
import { mergeAndDeduplicateSources, SearchService } from "./search-tools.js";
import type { ResearchOutcome, ResearchTask, TaskSummary } from "./types.js";

export interface OrchestratorOptions {
  /** 并行检索的最大并发数；<=0 或省略表示全部并行 */
  concurrency?: number;
  /** 进度回调：CLI 用它打印阶段日志，前端场景可替换为 SSE 推送 */
  onProgress?: (message: string) => void;
}

/**
 * 确定性生成参考文献章节：按任务分组列出该任务去重后的来源。
 * 任务总结里的 [n] 引用即指向本列表的第 n 条（编号以「任务内」为单位，
 * 见 README 14.4 对全局重编号取舍的说明）。
 */
export function buildReferencesSection(summaries: TaskSummary[]): string {
  const lines: string[] = ["## 参考文献", ""];
  summaries.forEach((s, i) => {
    lines.push(`### 任务 ${i + 1}：${s.task.title}`);
    if (s.sources.length === 0) {
      lines.push("（无来源）");
    } else {
      s.sources.forEach((src, j) => {
        lines.push(`${j + 1}. ${src.title} —— ${src.url}`);
      });
    }
    lines.push("");
  });
  return lines.join("\n").trimEnd();
}

/** 带并发上限的并行执行（零依赖实现，等价于分片 Promise.all） */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const effective = limit > 0 ? Math.min(limit, items.length) : items.length;
  const results: R[] = new Array<R>(items.length);
  for (let start = 0; start < items.length; start += effective) {
    const batch = items.slice(start, start + effective);
    const batchResults = await Promise.all(
      batch.map((item, j) => worker(item, start + j)),
    );
    batchResults.forEach((r, j) => {
      results[start + j] = r;
    });
  }
  return results;
}

export class DeepResearchOrchestrator {
  private readonly llm: LlmClient;
  private readonly searchService: SearchService;
  private readonly clarifier: ClarifierAgent;
  private readonly planner: PlannerAgent;
  private readonly writer: WriterAgent;
  private readonly options: OrchestratorOptions;

  constructor(
    llm: LlmClient,
    searchService: SearchService,
    options: OrchestratorOptions = {},
  ) {
    this.llm = llm;
    this.searchService = searchService;
    this.options = options;
    this.clarifier = new ClarifierAgent(llm);
    this.planner = new PlannerAgent(llm);
    this.writer = new WriterAgent(llm);
  }

  private notify(message: string): void {
    this.options.onProgress?.(message);
  }

  /** 执行完整研究流程，返回结构化产出（含最终报告） */
  async research(topic: string): Promise<ResearchOutcome> {
    // 阶段 1：问题澄清
    this.notify("【阶段 1/5】问题澄清：把主题改写为聚焦的研究问题……");
    const clarification = await this.clarifier.clarify(topic);
    this.notify(`  澄清后的研究问题：${clarification.refinedTopic}`);

    // 阶段 2：生成检索计划
    this.notify("【阶段 2/5】生成检索计划：拆解为 3-5 个待办子任务……");
    const plan = await this.planner.plan(topic, clarification);
    plan.forEach((t, i) => {
      this.notify(`  任务 ${i + 1}：${t.title}（查询：${t.query}）`);
    });

    // 阶段 3：并行检索（每个子任务一个 ReAct Searcher）
    this.notify(`【阶段 3/5】并行检索：${plan.length} 个 Searcher 同时工作……`);
    const summaries = await mapWithConcurrency(
      plan,
      this.options.concurrency ?? 0,
      async (task, index) => {
        this.notify(`  检索子任务 ${index + 1}/${plan.length}：${task.title}`);
        const searcher = new SearcherAgent(this.llm, this.searchService);
        const summary = await searcher.research(topic, task);
        this.notify(`  子任务 ${index + 1} 完成，收集来源 ${summary.sources.length} 条`);
        return summary;
      },
    );

    // 阶段 4：综合去重
    const totalCollected = summaries.reduce((n, s) => n + s.sources.length, 0);
    const merged = mergeAndDeduplicateSources(summaries.map((s) => s.sources));
    this.notify(
      `【阶段 4/5】综合去重：共收集 ${totalCollected} 条来源，跨任务去重后剩 ${merged.length} 条`,
    );

    // 阶段 5：写报告
    this.notify("【阶段 5/5】生成最终报告……");
    const body = await this.writer.write(topic, clarification, summaries, merged);
    const report = `${body.trim()}\n\n${buildReferencesSection(summaries)}`;

    return { topic, clarification, plan, summaries, sources: merged, report };
  }
}
