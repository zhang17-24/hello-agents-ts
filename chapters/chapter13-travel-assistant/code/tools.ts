/**
 * 第 13 章：旅行领域工具
 *
 * 对应原书 13.4「工具集成」的 TS 移植。原书通过 MCP 协议接入
 * 高德地图 MCP 服务器（POI 搜索 / 天气 / 路线规划，需 AMAP_API_KEY）。
 * TS 版遵守「零运行时依赖 + 零 key 可实跑」的约束，改用：
 *   - 天气：wttr.in 免费天气 API（原生 fetch，无需任何 key）
 *   - 景点：SERPAPI_API_KEY 配置后走 SerpApi 真实搜索（复用第 4 章思路）；
 *           未配置时回退到内置离线数据，保证无 key 也能完整演示
 *   - 预算：直接复用核心库 calculatorTool（见 agent.ts）
 */

import { ToolError } from "../../../src/index.js";
import type { Tool } from "../../../src/index.js";

// ============ 天气工具（wttr.in，零 key） ============

type WeatherArgs = {
  /** 城市名，如「北京」「Shanghai」 */
  city: string;
};

/** wttr.in 返回的 JSON 结构（只声明用到的字段） */
interface WttrCurrentCondition {
  temp_C?: string;
  humidity?: string;
  windspeedKmph?: string;
  weatherDesc?: Array<{ value?: string }>;
}

interface WttrHourlyItem {
  time?: string;
  weatherDesc?: Array<{ value?: string }>;
}

interface WttrDay {
  date?: string;
  maxtempC?: string;
  mintempC?: string;
  hourly?: WttrHourlyItem[];
}

interface WttrResponse {
  current_condition?: WttrCurrentCondition[];
  weather?: WttrDay[];
}

/** wttr.in 的天气描述是英文，映射成中文（对应原书「温度字符串解析」的数据清洗思路） */
const WEATHER_CN: Array<[string, string]> = [
  ["patchy rain", "局部阵雨"],
  ["light rain", "小雨"],
  ["heavy rain", "大雨"],
  ["thunder", "雷雨"],
  ["drizzle", "毛毛雨"],
  ["rain", "雨"],
  ["snow", "雪"],
  ["smoke", "霾"],
  ["haze", "霾"],
  ["sunny", "晴"],
  ["clear", "晴"],
  ["overcast", "阴"],
  ["cloudy", "多云"],
  ["mist", "薄雾"],
  ["fog", "雾"],
];

export function translateWeather(desc: string): string {
  const lower = desc.toLowerCase();
  for (const [en, cn] of WEATHER_CN) {
    if (lower.includes(en)) return cn;
  }
  return desc;
}

/** 取指定时刻（如 "1200"）的天气描述，找不到则回退到第一条 */
function descAt(hourly: WttrHourlyItem[] | undefined, time: string): string {
  if (!hourly || hourly.length === 0) return "未知";
  const hit = hourly.find((h) => h.time === time);
  const item = hit ?? hourly[0];
  return translateWeather(item?.weatherDesc?.[0]?.value ?? "未知");
}

/**
 * 从 wttr.in 拉取天气并整理成 Agent 可读的中文摘要。
 * 独立成纯函数，方便测试与复用。
 */
export async function fetchWeatherReport(city: string): Promise<string> {
  const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new ToolError("weather", `wttr.in 返回 HTTP ${res.status}`);
  }
  const data = (await res.json()) as WttrResponse;

  const current = data.current_condition?.[0];
  if (!current) {
    throw new ToolError("weather", "未解析到当前天气数据");
  }
  const lines: string[] = [];
  const desc = translateWeather(current.weatherDesc?.[0]?.value ?? "未知");
  lines.push(
    `${city} 当前天气：${desc}，气温 ${current.temp_C ?? "?"}°C，` +
      `湿度 ${current.humidity ?? "?"}%，风速 ${current.windspeedKmph ?? "?"}km/h`,
  );
  const forecast = (data.weather ?? []).slice(0, 3);
  if (forecast.length > 0) {
    lines.push(`未来 ${forecast.length} 天预报：`);
    for (const day of forecast) {
      lines.push(
        `- ${day.date ?? "?"}：白天 ${descAt(day.hourly, "1200")}，` +
          `夜间 ${descAt(day.hourly, "2100")}，气温 ${day.mintempC ?? "?"}~${day.maxtempC ?? "?"}°C`,
      );
    }
  }
  return lines.join("\n");
}

export const weatherTool: Tool<WeatherArgs, string> = {
  name: "weather",
  description:
    "查询指定城市的实时天气与未来 3 天天气预报（数据来自 wttr.in 免费服务，无需 API key）。" +
    "规划行程、安排户外活动前应使用此工具。",
  parameters: {
    type: "object",
    properties: {
      city: { type: "string", description: "城市名，如「北京」「Shanghai」" },
    },
    required: ["city"],
  },
  async execute(args: WeatherArgs): Promise<string> {
    if (!args.city || typeof args.city !== "string") {
      throw new ToolError("weather", "缺少 city 参数");
    }
    return fetchWeatherReport(args.city.trim());
  },
};

// ============ 景点搜索工具（SerpApi + 内置离线数据回退） ============

type AttractionSearchArgs = {
  /** 搜索关键词，如「历史文化景点」「博物馆」 */
  query: string;
  /** 城市名 */
  city: string;
};

interface AttractionInfo {
  name: string;
  address: string;
  ticketPrice: number;
  visitMinutes: number;
  description: string;
  /** 偏好标签：用于按用户偏好（历史文化/自然风光…）过滤 */
  tags: string[];
}

/** 内置离线景点数据（教学演示用，覆盖 5 个热门城市；配置 SERPAPI_API_KEY 后走真实搜索） */
const BUILT_IN_ATTRACTIONS: Record<string, AttractionInfo[]> = {
  北京: [
    { name: "故宫博物院", address: "东城区景山前街4号", ticketPrice: 60, visitMinutes: 150, description: "明清两代皇宫，世界现存规模最大的木质结构古建筑群。", tags: ["历史文化", "博物馆"] },
    { name: "天坛公园", address: "东城区天坛路", ticketPrice: 15, visitMinutes: 120, description: "明清皇帝祭天祈谷的场所，以祈年殿闻名。", tags: ["历史文化"] },
    { name: "颐和园", address: "海淀区新建宫门路19号", ticketPrice: 30, visitMinutes: 180, description: "皇家园林，昆明湖与万寿山相映成趣。", tags: ["历史文化", "自然风光"] },
    { name: "八达岭长城", address: "延庆区G6京藏高速58号出口", ticketPrice: 40, visitMinutes: 240, description: "明长城精华段，「不到长城非好汉」。", tags: ["历史文化", "自然风光"] },
    { name: "中国国家博物馆", address: "东城区东长安街16号", ticketPrice: 0, visitMinutes: 150, description: "国家级综合博物馆，需提前预约。", tags: ["历史文化", "博物馆"] },
    { name: "南锣鼓巷", address: "东城区南锣鼓巷", ticketPrice: 0, visitMinutes: 90, description: "老北京胡同文化街区，小吃与文创聚集地。", tags: ["美食", "网红打卡"] },
  ],
  上海: [
    { name: "外滩", address: "黄浦区中山东一路", ticketPrice: 0, visitMinutes: 90, description: "万国建筑博览群，隔江相望陆家嘴天际线。", tags: ["网红打卡", "自然风光"] },
    { name: "豫园", address: "黄浦区福佑路168号", ticketPrice: 40, visitMinutes: 120, description: "明代江南古典园林，毗邻城隍庙小吃街。", tags: ["历史文化", "美食"] },
    { name: "上海博物馆", address: "黄浦区人民大道201号", ticketPrice: 0, visitMinutes: 150, description: "青铜器与书画收藏闻名，需预约。", tags: ["历史文化", "博物馆"] },
    { name: "东方明珠", address: "浦东新区世纪大道1号", ticketPrice: 199, visitMinutes: 120, description: "上海地标，观光层可俯瞰全城。", tags: ["网红打卡"] },
    { name: "上海迪士尼乐园", address: "浦东新区川沙新镇", ticketPrice: 475, visitMinutes: 480, description: "中国大陆首座迪士尼主题乐园。", tags: ["亲子"] },
  ],
  西安: [
    { name: "秦始皇兵马俑博物馆", address: "临潼区秦陵北路", ticketPrice: 120, visitMinutes: 180, description: "世界第八大奇迹，秦代陶俑军阵。", tags: ["历史文化", "博物馆"] },
    { name: "大雁塔", address: "雁塔区慈恩路", ticketPrice: 40, visitMinutes: 120, description: "唐代玄奘译经之地，大慈恩寺内。", tags: ["历史文化"] },
    { name: "西安城墙", address: "碑林区南大街", ticketPrice: 54, visitMinutes: 120, description: "中国现存最完整的古代城垣，可骑行环城。", tags: ["历史文化", "网红打卡"] },
    { name: "回民街", address: "莲湖区北院门", ticketPrice: 0, visitMinutes: 120, description: "西安美食地标，肉夹馍、羊肉泡馍聚集地。", tags: ["美食"] },
  ],
  杭州: [
    { name: "西湖", address: "西湖区龙井路1号", ticketPrice: 0, visitMinutes: 240, description: "世界文化遗产，苏堤春晓、断桥残雪。", tags: ["自然风光", "历史文化"] },
    { name: "灵隐寺", address: "西湖区法云弄1号", ticketPrice: 75, visitMinutes: 150, description: "千年古刹，飞来峰造像。", tags: ["历史文化"] },
    { name: "西溪国家湿地公园", address: "西湖区天目山路518号", ticketPrice: 80, visitMinutes: 180, description: "城市湿地，摇橹船体验江南水乡。", tags: ["自然风光"] },
    { name: "雷峰塔", address: "西湖区南山路15号", ticketPrice: 40, visitMinutes: 90, description: "《白蛇传》传说发生地，俯瞰西湖全景。", tags: ["历史文化", "网红打卡"] },
  ],
  成都: [
    { name: "成都大熊猫繁育研究基地", address: "成华区熊猫大道1375号", ticketPrice: 55, visitMinutes: 180, description: "近距离观察大熊猫，建议上午前往。", tags: ["亲子", "自然风光"] },
    { name: "宽窄巷子", address: "青羊区长顺街", ticketPrice: 0, visitMinutes: 120, description: "清代古街区，茶馆与川味小吃。", tags: ["美食", "历史文化"] },
    { name: "武侯祠", address: "武侯区武侯祠大街231号", ticketPrice: 50, visitMinutes: 120, description: "三国文化圣地，君臣合祀祠庙。", tags: ["历史文化"] },
    { name: "都江堰", address: "都江堰市公园路", ticketPrice: 80, visitMinutes: 240, description: "两千余年仍在运转的水利工程。", tags: ["历史文化", "自然风光"] },
  ],
};

/** 按城市匹配内置数据（「北京市」↔「北京」互相包含即可命中） */
function findBuiltInCity(city: string): string | undefined {
  return Object.keys(BUILT_IN_ATTRACTIONS).find((k) => city.includes(k) || k.includes(city));
}

/** 按用户偏好过滤：query 中出现的偏好标签必须命中景点的 tags */
export function searchBuiltInAttractions(city: string, query: string): AttractionInfo[] {
  const key = findBuiltInCity(city);
  if (!key) return [];
  const list = BUILT_IN_ATTRACTIONS[key] ?? [];
  const matchedTag = list
    .flatMap((a) => a.tags)
    .find((tag) => query.includes(tag));
  if (!matchedTag) return list;
  return list.filter((a) => a.tags.includes(matchedTag));
}

/** 把景点列表格式化成 Agent 可读文本 */
export function formatAttractions(city: string, query: string, list: AttractionInfo[]): string {
  if (list.length === 0) {
    return `未找到${city}的「${query}」相关景点（当前使用内置离线数据，覆盖城市有限；配置 SERPAPI_API_KEY 后可真实搜索）。`;
  }
  const body = list
    .map(
      (a, i) =>
        `${i + 1}. ${a.name}｜${a.address}｜门票 ${a.ticketPrice} 元｜建议游览 ${a.visitMinutes} 分钟\n` +
        `   简介：${a.description}`,
    )
    .join("\n");
  return `${city}的「${query}」相关景点（内置离线数据，教学演示用）：\n${body}`;
}

/** SerpApi 搜索结果结构（复用第 4 章 search.ts 的解析思路） */
interface SerpApiResult {
  answer_box_list?: string[];
  answer_box?: { answer?: string };
  knowledge_graph?: { description?: string };
  organic_results?: Array<{ title?: string; snippet?: string }>;
}

async function searchViaSerpApi(query: string, city: string): Promise<string> {
  const apiKey = process.env.SERPAPI_API_KEY;
  if (!apiKey) {
    return "错误：SERPAPI_API_KEY 未配置。";
  }
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google");
  url.searchParams.set("q", `${city} ${query} 景点 门票`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("gl", "cn");
  url.searchParams.set("hl", "zh-cn");
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return `搜索请求失败：HTTP ${res.status}`;
    const data = (await res.json()) as SerpApiResult;
    if (data.answer_box_list?.length) return data.answer_box_list.join("\n");
    if (data.answer_box?.answer) return data.answer_box.answer;
    if (data.knowledge_graph?.description) return data.knowledge_graph.description;
    const organic = data.organic_results ?? [];
    if (organic.length > 0) {
      return organic
        .slice(0, 3)
        .map((r, i) => `[${i + 1}] ${r.title ?? ""}\n${r.snippet ?? ""}`)
        .join("\n\n");
    }
    return `对不起，没有找到关于「${query}」的景点信息。`;
  } catch (err) {
    return `搜索时发生错误：${err instanceof Error ? err.message : String(err)}`;
  }
}

export const attractionSearchTool: Tool<AttractionSearchArgs, string> = {
  name: "search_attractions",
  description:
    "搜索指定城市的景点信息（名称、地址、门票、建议游览时长）。" +
    "配置 SERPAPI_API_KEY 时使用真实网页搜索；未配置时使用内置离线数据。" +
    "规划行程、推荐景点前必须使用此工具，不要凭空编造景点。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "搜索关键词，如「历史文化景点」「博物馆」「自然风光」" },
      city: { type: "string", description: "城市名，如「北京」" },
    },
    required: ["query", "city"],
  },
  async execute(args: AttractionSearchArgs): Promise<string> {
    if (!args.city || typeof args.city !== "string") {
      throw new ToolError("search_attractions", "缺少 city 参数");
    }
    if (!args.query || typeof args.query !== "string") {
      throw new ToolError("search_attractions", "缺少 query 参数");
    }
    if (process.env.SERPAPI_API_KEY) {
      return searchViaSerpApi(args.query.trim(), args.city.trim());
    }
    return formatAttractions(
      args.city.trim(),
      args.query.trim(),
      searchBuiltInAttractions(args.city.trim(), args.query.trim()),
    );
  },
};
