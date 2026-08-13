/**
 * 第 4 章：网页搜索工具（SerpApi 实现）
 *
 * 对应原书 tools.py 的 TS 移植：通过 SerpApi 的 Google 搜索接口，
 * 智能解析结果，优先返回直接答案/知识图谱，其次返回前三条摘要。
 * 使用前需在 .env 中配置 SERPAPI_API_KEY（https://serpapi.com）。
 */
import type { Tool } from "../../../src/index.js";

type SearchArgs = {
  /** 搜索关键词 */
  query: string;
};

interface SerpApiResult {
  answer_box_list?: string[];
  answer_box?: { answer?: string };
  knowledge_graph?: { description?: string };
  organic_results?: Array<{ title?: string; snippet?: string }>;
}

export const searchTool: Tool<SearchArgs, string> = {
  name: "search",
  description:
    "网页搜索引擎。当需要回答关于时事、事实以及模型知识库中找不到的信息时使用此工具。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "搜索关键词，如「华为最新款手机」" },
    },
    required: ["query"],
  },
  async execute(args: SearchArgs): Promise<string> {
    const apiKey = process.env.SERPAPI_API_KEY;
    if (!apiKey) {
      return "错误：SERPAPI_API_KEY 未在 .env 文件中配置。";
    }

    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google");
    url.searchParams.set("q", args.query);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("gl", "cn");
    url.searchParams.set("hl", "zh-cn");

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) {
        return `搜索请求失败：HTTP ${res.status}`;
      }
      const data = (await res.json()) as SerpApiResult;

      // 智能解析：优先寻找最直接的答案
      if (data.answer_box_list?.length) {
        return data.answer_box_list.join("\n");
      }
      if (data.answer_box?.answer) {
        return data.answer_box.answer;
      }
      if (data.knowledge_graph?.description) {
        return data.knowledge_graph.description;
      }
      const organic = data.organic_results ?? [];
      if (organic.length > 0) {
        return organic
          .slice(0, 3)
          .map((r, i) => `[${i + 1}] ${r.title ?? ""}\n${r.snippet ?? ""}`)
          .join("\n\n");
      }
      return `对不起，没有找到关于 "${args.query}" 的信息。`;
    } catch (err) {
      return `搜索时发生错误：${err instanceof Error ? err.message : String(err)}`;
    }
  },
};
