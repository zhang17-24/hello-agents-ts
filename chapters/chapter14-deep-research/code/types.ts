/**
 * 第 14 章：深度研究智能体 —— 公共类型定义
 *
 * 对应原书 backend/src/models.py 的 TS 移植。
 * 原书用 Pydantic dataclass（TodoItem / SummaryState），
 * TS 版用纯接口 + 运行时校验（见 agents.ts 的 toTask 类型守卫）。
 */

/** 一个待研究子任务（TODO），对应原书 TodoItem 的核心字段 */
export interface ResearchTask {
  /** 任务标题（简洁明了） */
  title: string;
  /** 任务意图：为什么要研究这个 */
  intent: string;
  /** 搜索查询：用于搜索引擎的查询字符串 */
  query: string;
}

/** 单条搜索结果，对应原书 SearchTool 结构化返回的 results 元素 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 问题澄清阶段的输出：更聚焦的研究问题 + 澄清性子问题 */
export interface Clarification {
  refinedTopic: string;
  questions: string[];
}

/** 单个子任务的研究产出：总结文本 + 该任务实际用到的来源 */
export interface TaskSummary {
  task: ResearchTask;
  /** Markdown 总结，观点后带 [n] 引用标记（n 指向 sources 的下标 + 1） */
  summary: string;
  /** 该任务检索得到的来源（已去重） */
  sources: SearchResult[];
}

/** 一次完整深度研究的产出 */
export interface ResearchOutcome {
  topic: string;
  clarification: Clarification;
  plan: ResearchTask[];
  summaries: TaskSummary[];
  /** 跨任务全局去重后的来源列表（用于交叉验证与统计） */
  sources: SearchResult[];
  /** 最终报告（Markdown，含确定性生成的参考文献） */
  report: string;
}

/**
 * 搜索提供方：真实搜索引擎（SerpApi / DuckDuckGo）或 mock 预设都可以注入。
 * 通过函数签名解耦，是「中间层隔离外部服务」思想的最小实现。
 */
export type SearchProvider = (
  query: string,
  maxResults: number,
) => Promise<SearchResult[]>;
