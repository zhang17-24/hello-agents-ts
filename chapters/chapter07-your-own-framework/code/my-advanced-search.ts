/**
 * 第 7 章：多源智能搜索工具（对应原书 my_advanced_search.py）
 *
 * 设计模式：多搜索源整合 + 自动选择。
 * 按优先级尝试 Tavily（AI 搜索）→ SerpApi（Google），
 * 任一源返回有效结果即用；全部失败时给出清晰指引。
 *
 * 需要至少配置一个密钥：
 *   TAVILY_API_KEY（https://tavily.com）或 SERPAPI_API_KEY（https://serpapi.com）
 */
import type { Tool } from "../../../src/index.js";

type SearchArgs = { query: string };

type SearchSourceName = "tavily" | "serpapi";

interface SearchSource {
  name: SearchSourceName;
  envKey: string;
  search: (query: string, apiKey: string) => Promise<string>;
}

const SOURCES: SearchSource[] = [
  {
    name: "tavily",
    envKey: "TAVILY_API_KEY",
    search: async (query, apiKey) => {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: 3,
          include_answer: true,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`Tavily HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        answer?: string;
        results?: Array<{ title?: string; content?: string; url?: string }>;
      };
      const parts: string[] = [];
      if (data.answer) parts.push(data.answer);
      for (const r of data.results ?? []) {
        parts.push(`- ${r.title ?? ""}: ${r.content ?? ""} (${r.url ?? ""})`);
      }
      return parts.join("\n\n");
    },
  },
  {
    name: "serpapi",
    envKey: "SERPAPI_API_KEY",
    search: async (query, apiKey) => {
      const url = new URL("https://serpapi.com/search.json");
      url.searchParams.set("engine", "google");
      url.searchParams.set("q", query);
      url.searchParams.set("api_key", apiKey);
      url.searchParams.set("gl", "cn");
      url.searchParams.set("hl", "zh-cn");
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) {
        throw new Error(`SerpApi HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        answer_box?: { answer?: string };
        organic_results?: Array<{ title?: string; snippet?: string }>;
      };
      const parts: string[] = [];
      if (data.answer_box?.answer) parts.push(data.answer_box.answer);
      for (const r of (data.organic_results ?? []).slice(0, 3)) {
        parts.push(`- ${r.title ?? ""}: ${r.snippet ?? ""}`);
      }
      return parts.join("\n\n");
    },
  },
];

function availableSources(): SearchSource[] {
  return SOURCES.filter((s) => process.env[s.envKey]);
}

export const myAdvancedSearchTool: Tool<SearchArgs, string> = {
  name: "my_advanced_search",
  description:
    "智能搜索工具，整合多个搜索源（Tavily AI 搜索、SerpApi Google 搜索），" +
    "自动选择最佳结果。当需要最新事实或模型知识库中没有的信息时使用。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "搜索关键词" },
    },
    required: ["query"],
  },
  async execute(args: SearchArgs): Promise<string> {
    if (!args.query?.trim()) {
      return "错误：搜索查询不能为空";
    }
    const sources = availableSources();
    if (sources.length === 0) {
      return (
        "没有可用的搜索源，请配置以下 API 密钥之一（写入 .env）：\n" +
        "1. TAVILY_API_KEY（https://tavily.com）\n" +
        "2. SERPAPI_API_KEY（https://serpapi.com）\n" +
        "配置后重新运行程序。"
      );
    }

    console.log(`[my_advanced_search] 可用搜索源: ${sources.map((s) => s.name).join(", ")}`);

    for (const source of sources) {
      try {
        const result = await source.search(args.query, process.env[source.envKey]!);
        if (result.trim()) {
          return `[${source.name}] ${result}`;
        }
      } catch (err) {
        console.log(`[my_advanced_search] ${source.name} 失败，尝试下一个源：${err instanceof Error ? err.message : err}`);
      }
    }
    return `所有搜索源均失败，未找到关于 "${args.query}" 的信息。`;
  },
};
