/**
 * 第 14 章：搜索工具系统（对应原书 backend/src/services/search.py 与 utils.py）
 *
 * 三层设计：
 *   1. 纯函数层：去重 / Token 截断 / 合并去重 / 格式化 —— 可单测、与网络无关；
 *   2. 引擎层：SerpApi（复用第 4 章思路，需 API Key）与 DuckDuckGo HTML
 *      （免费、无需 Key，原生 fetch + 正则解析，零运行时依赖）；
 *   3. 服务层：SearchService 把引擎封装成统一的 SearchProvider 接口，
 *      对 Agent 暴露为 web_search 工具。原书特意把 SearchTool 的执行结果
 *      「通过中间层返回给 Agent」，而不是让总结 Agent 自己搜——TS 版把
 *      搜索留给 Searcher（ReActAgent + web_search 工具），服务层只负责
 *      去重、截断与格式化，两种思路在 14.3 节对照讲解。
 */
import type { Tool } from "../../../src/index.js";
import type { SearchProvider, SearchResult } from "./types.js";

/** 简单 Token 估算：1 token ≈ 4 个字符（原书 utils.py 的 CHARS_PER_TOKEN） */
const CHARS_PER_TOKEN = 4;

/**
 * 按 URL 去重，保留首次出现的来源（对应原书 deduplicate_sources）。
 * 纯函数：不修改入参，返回新数组。
 */
export function deduplicateSources(sources: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  const unique: SearchResult[] = [];
  for (const source of sources) {
    if (!source.url || seen.has(source.url)) continue;
    seen.add(source.url);
    unique.push(source);
  }
  return unique;
}

/**
 * 限制每条来源的摘要长度，防止上下文爆炸（对应原书 limit_source_tokens）。
 */
export function limitSourceTokens(
  sources: SearchResult[],
  maxTokensPerSource = 2000,
): SearchResult[] {
  const maxChars = maxTokensPerSource * CHARS_PER_TOKEN;
  // 与原书一致：总是返回新对象（{**source, "snippet": ...}），避免共享引用
  return sources.map((source) => ({
    ...source,
    snippet:
      source.snippet.length > maxChars
        ? `${source.snippet.slice(0, maxChars)}...`
        : source.snippet,
  }));
}

/**
 * 跨任务合并 + 全局去重（对应 14.4 节「综合去重」阶段）。
 * 保留首次出现顺序：先完成的任务来源排在前面。
 */
export function mergeAndDeduplicateSources(
  groups: SearchResult[][],
): SearchResult[] {
  return deduplicateSources(groups.flat());
}

/**
 * 把搜索结果格式化为带编号的文本，编号 [n] 供总结/报告引用。
 */
export function formatSearchResults(results: SearchResult[]): string {
  if (results.length === 0) {
    return "没有找到相关结果。";
  }
  return results
    .map(
      (r, i) =>
        `[${i + 1}] ${r.title}\nURL: ${r.url}\n摘要: ${r.snippet || "（无摘要）"}`,
    )
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// 引擎层：两个可互换的 SearchProvider
// ---------------------------------------------------------------------------

interface SerpApiOrganicResult {
  title?: string;
  link?: string;
  snippet?: string;
}

interface SerpApiResponse {
  organic_results?: SerpApiOrganicResult[];
}

/**
 * SerpApi 搜索（复用第 4 章思路）：需要 .env 中的 SERPAPI_API_KEY。
 * 第 4 章返回「最直接的答案」，这里按深度研究的需求返回结构化结果列表。
 */
export async function serpapiSearch(
  query: string,
  maxResults = 5,
): Promise<SearchResult[]> {
  const apiKey = process.env.SERPAPI_API_KEY;
  if (!apiKey) {
    throw new Error("SERPAPI_API_KEY 未在 .env 文件中配置（https://serpapi.com）");
  }

  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google");
  url.searchParams.set("q", query);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("hl", "zh-cn");

  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`SerpApi 返回 HTTP ${res.status}`);
  }
  const data = (await res.json()) as SerpApiResponse;

  return (data.organic_results ?? []).slice(0, maxResults).map((r) => ({
    title: r.title ?? r.link ?? "",
    url: r.link ?? "",
    snippet: r.snippet ?? "",
  }));
}

/** 剥除 HTML 标签并还原常见实体 */
function cleanHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

/** DuckDuckGo 结果链接是重定向地址，从 uddg 参数还原真实 URL */
function resolveDdgUrl(href: string): string {
  const encoded = /uddg=([^&]+)/.exec(href)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return href;
    }
  }
  return href.startsWith("//") ? `https:${href}` : href;
}

/**
 * DuckDuckGo HTML 搜索（免费、无需 API Key）。
 * 使用原生 fetch POST 到 html.duckduckgo.com/html/，再用正则解析
 * result__a（标题/链接）与 result__snippet（摘要）。
 *
 * 注意：该接口面向浏览器，可能限流或返回反爬页面，解析失败时抛错，
 * 由 SearchService 捕获并降级为空结果（对应原书的 notices 机制）。
 */
export async function duckduckgoSearch(
  query: string,
  maxResults = 5,
): Promise<SearchResult[]> {
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ q: query }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`DuckDuckGo 返回 HTTP ${res.status}（可能被限流，请稍后重试）`);
  }
  const html = await res.text();

  const linkMatches = [
    ...html.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi),
  ];
  const snippetMatches = [
    ...html.matchAll(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi),
  ];

  const results: SearchResult[] = [];
  for (let i = 0; i < linkMatches.length && results.length < maxResults; i++) {
    const match = linkMatches[i];
    if (!match) continue;
    const url = resolveDdgUrl(match[1] ?? "");
    const title = cleanHtml(match[2] ?? "");
    if (!url || !title) continue;
    const snippet = cleanHtml(snippetMatches[i]?.[1] ?? "");
    results.push({ title, url, snippet });
  }
  return results;
}

// ---------------------------------------------------------------------------
// 服务层：统一入口 + 结果治理
// ---------------------------------------------------------------------------

/**
 * 搜索调度服务（对应原书 SearchService）：
 *   执行搜索 → 去重 → 截断 → 记录。引擎以 SearchProvider 注入，
 *   真实模式用 SerpApi / DuckDuckGo，mock 模式用预设数据。
 */
export class SearchService {
  private readonly provider: SearchProvider;
  private readonly maxTokensPerSource: number;

  constructor(provider: SearchProvider, maxTokensPerSource = 2000) {
    this.provider = provider;
    this.maxTokensPerSource = maxTokensPerSource;
  }

  /** 执行一次搜索；失败时降级为空列表（原书「错误处理：返回 [] + notices」） */
  async search(query: string, maxResults = 5): Promise<SearchResult[]> {
    let raw: SearchResult[];
    try {
      raw = await this.provider(query, maxResults);
    } catch (err) {
      console.error(
        `搜索失败：${query} —— ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
    const unique = deduplicateSources(raw).slice(0, maxResults);
    return limitSourceTokens(unique, this.maxTokensPerSource);
  }
}

/**
 * 把 SearchService 包装成 Agent 可调用的 web_search 工具。
 * @param service 搜索服务
 * @param onResults 可选回调：每次返回结果时触发，Searcher 用它收集本任务的来源
 */
export function createWebSearchTool(
  service: SearchService,
  onResults?: (results: SearchResult[]) => void,
): Tool<{ query: string }, string> {
  return {
    name: "web_search",
    description:
      "网页搜索引擎。输入搜索关键词，返回带编号 [n] 的结果列表（标题、URL、摘要）。" +
      "总结时用 [n] 标注每个观点对应的来源编号。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词，建议使用准确的关键词组合" },
      },
      required: ["query"],
    },
    async execute(args: { query: string }): Promise<string> {
      const results = await service.search(args.query, 5);
      onResults?.(results);
      return formatSearchResults(results);
    },
  };
}
