/**
 * 第 13 章：智能旅行助手测试
 *
 * 覆盖两块：
 *   1. mock 模式全流程：MockLlmClient + PlanSolveAgent 完整走通
 *      规划 → 工具调用（weather/search/calculator）→ 行程 JSON → 结构化解析；
 *   2. 工具与数据模型的纯逻辑：温度解析、预算计算、行程编辑、
 *      wttr.in 解析、内置景点数据、兜底计划。
 *
 * 运行：npx vitest run chapters/chapter13-travel-assistant
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ToolRegistry } from "../../../src/index.js";
import { TravelPlannerAgent } from "./agent.js";
import { MockLlmClient } from "./mock-llm.js";
import { attractionSearchTool, searchBuiltInAttractions, translateWeather, weatherTool } from "./tools.js";
import {
  cloneTripPlan,
  computeBudget,
  createFallbackPlan,
  deleteAttraction,
  estimateDailyTransportCost,
  moveAttraction,
  normalizeTripPlan,
  parseTemperature,
  parseTripPlan,
  validateTripRequest,
} from "./types.js";
import type { TripPlan, TripRequest } from "./types.js";

function makeRequest(overrides: Partial<TripRequest> = {}): TripRequest {
  return {
    city: "北京",
    startDate: "2026-10-01",
    endDate: "2026-10-03",
    travelDays: 3,
    transportation: "公共交通",
    accommodation: "经济型酒店",
    preferences: ["历史文化"],
    ...overrides,
  };
}

function wttrResponse(): Response {
  return new Response(
    JSON.stringify({
      current_condition: [
        { temp_C: "27", humidity: "67", windspeedKmph: "6", weatherDesc: [{ value: "Sunny" }] },
      ],
      weather: [
        {
          date: "2026-10-01",
          maxtempC: "30",
          mintempC: "20",
          hourly: [
            { time: "1200", weatherDesc: [{ value: "Sunny" }] },
            { time: "2100", weatherDesc: [{ value: "Clear" }] },
          ],
        },
        {
          date: "2026-10-02",
          maxtempC: "28",
          mintempC: "19",
          hourly: [{ time: "1200", weatherDesc: [{ value: "Patchy rain nearby" }] }],
        },
      ],
    }),
    { status: 200 },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ============ 数据模型纯逻辑 ============

describe("parseTemperature（原书 field_validator 的移植）", () => {
  it("解析温度字符串与非法输入容错", () => {
    expect(parseTemperature("16°C")).toBe(16);
    expect(parseTemperature("25℃")).toBe(25);
    expect(parseTemperature("18°")).toBe(18);
    expect(parseTemperature(" -5°C ")).toBe(-5);
    expect(parseTemperature(22)).toBe(22);
    expect(parseTemperature("abc")).toBe(0);
    expect(parseTemperature(undefined)).toBe(0);
  });
});

describe("validateTripRequest（原书 Pydantic 校验的移植）", () => {
  it("合法请求通过", () => {
    expect(validateTripRequest(makeRequest())).toEqual([]);
  });

  it("非法日期与天数被拦截", () => {
    expect(validateTripRequest(makeRequest({ startDate: "10月1日" }))).toHaveLength(1);
    expect(validateTripRequest(makeRequest({ endDate: "2026-09-01" }))).toContain("结束日期不能早于开始日期");
    expect(validateTripRequest(makeRequest({ travelDays: 0 }))).toHaveLength(1);
    expect(validateTripRequest(makeRequest({ travelDays: 31 }))).toHaveLength(1);
    expect(validateTripRequest(makeRequest({ city: "  " }))).toContain("目的地城市不能为空");
  });
});

describe("parseTripPlan / normalizeTripPlan（原书 _parse_response 的移植）", () => {
  it("解析 ```json 代码块并完成类型转换", () => {
    const text = '好的，这是您的行程：\n```json\n{"city":"北京","start_date":"2026-10-01","end_date":"2026-10-03",' +
      '"days":[{"date":"2026-10-01","day_index":0,"description":"第1天",' +
      '"transportation":"公共交通","accommodation":"经济型酒店",' +
      '"attractions":[{"name":"故宫","address":"东城区","location":{"longitude":116.39,"latitude":39.91},' +
      '"visit_duration":150,"description":"皇宫","ticket_price":"60"}],' +
      '"meals":[{"type":"lunch","name":"午餐","estimated_cost":"40"}]}],' +
      '"weather_info":[{"date":"2026-10-01","day_weather":"晴","night_weather":"多云",' +
      '"day_temp":"25°C","night_temp":"15℃"}],' +
      '"overall_suggestions":"注意防晒","budget":{"total_attractions":60,"total_hotels":700,' +
      '"total_meals":120,"total_transportation":30}}```';
    const plan = parseTripPlan(text);
    expect(plan).not.toBeNull();
    expect(plan?.city).toBe("北京");
    expect(plan?.days).toHaveLength(1);
    expect(plan?.days[0]?.attractions[0]?.ticket_price).toBe(60); // 字符串 "60" → 数字
    expect(plan?.weather_info[0]?.day_temp).toBe(25); // "25°C" → 25
    expect(plan?.weather_info[0]?.night_temp).toBe(15); // "15℃" → 15
    expect(plan?.budget?.total).toBe(60 + 700 + 120 + 30);
  });

  it("非法 JSON / 缺 days 时返回 null（由兜底计划接住）", () => {
    expect(parseTripPlan("抱歉，我无法生成行程。")).toBeNull();
    expect(parseTripPlan('{"city":"北京","days":[]}')).toBeNull();
    expect(parseTripPlan("```json\n{broken json```")).toBeNull();
    expect(normalizeTripPlan("不是对象")).toBeNull();
  });
});

describe("createFallbackPlan / computeBudget / 行程编辑", () => {
  it("兜底计划结构与日期连续", () => {
    const plan = createFallbackPlan(makeRequest());
    expect(plan.days).toHaveLength(3);
    expect(plan.days[0]?.date).toBe("2026-10-01");
    expect(plan.days[1]?.date).toBe("2026-10-02");
    expect(plan.days[0]?.attractions).toHaveLength(2);
    expect(plan.days[0]?.meals.map((m) => m.type)).toEqual(["breakfast", "lunch", "dinner"]);
  });

  it("computeBudget 按行程内容汇总（确定性代码）", () => {
    const plan: TripPlan = {
      city: "北京",
      start_date: "2026-10-01",
      end_date: "2026-10-02",
      days: [
        {
          date: "2026-10-01",
          day_index: 0,
          description: "第1天",
          transportation: "公共交通",
          accommodation: "经济型酒店",
          hotel: { name: "如家", estimated_cost: 350 },
          attractions: [
            { name: "故宫", address: "", location: { longitude: 0, latitude: 0 }, visit_duration: 150, description: "", ticket_price: 60 },
            { name: "天坛", address: "", location: { longitude: 0, latitude: 0 }, visit_duration: 120, description: "", ticket_price: 15 },
          ],
          meals: [
            { type: "breakfast", name: "早餐", estimated_cost: 20 },
            { type: "lunch", name: "午餐", estimated_cost: 40 },
            { type: "dinner", name: "晚餐", estimated_cost: 60 },
          ],
        },
        {
          date: "2026-10-02",
          day_index: 1,
          description: "第2天",
          transportation: "打车",
          accommodation: "经济型酒店",
          attractions: [],
          meals: [],
        },
      ],
      weather_info: [],
      overall_suggestions: "",
    };
    const budget = computeBudget(plan);
    expect(budget.total_attractions).toBe(75);
    expect(budget.total_hotels).toBe(350);
    expect(budget.total_meals).toBe(120);
    expect(budget.total_transportation).toBe(30 + 120); // 公共交通 30 + 打车 120
    expect(budget.total).toBe(75 + 350 + 120 + 150);
  });

  it("estimateDailyTransportCost 按交通方式估算", () => {
    expect(estimateDailyTransportCost("公共交通")).toBe(30);
    expect(estimateDailyTransportCost("自驾")).toBe(150);
    expect(estimateDailyTransportCost("包车游")).toBe(300);
    expect(estimateDailyTransportCost("徒步")).toBe(50);
  });

  it("moveAttraction / deleteAttraction 与越界保护", () => {
    const plan = createFallbackPlan(makeRequest());
    const day = plan.days[0];
    expect(day).toBeDefined();
    const first = day?.attractions[0]?.name;
    expect(moveAttraction(plan, 0, 0, "down")).toBe(true);
    expect(day?.attractions[1]?.name).toBe(first);
    expect(moveAttraction(plan, 0, 0, "up")).toBe(false); // 已在顶部，越界不动
    expect(deleteAttraction(plan, 0, 0)).toBe(true);
    expect(day?.attractions).toHaveLength(1);
    expect(deleteAttraction(plan, 0, 9)).toBe(false);
    expect(deleteAttraction(plan, 9, 0)).toBe(false);
  });

  it("cloneTripPlan 是深拷贝，互不影响", () => {
    const plan = createFallbackPlan(makeRequest());
    const copy = cloneTripPlan(plan);
    deleteAttraction(copy, 0, 0);
    expect(copy.days[0]?.attractions).toHaveLength(1);
    expect(plan.days[0]?.attractions).toHaveLength(2);
  });
});

// ============ 工具纯逻辑 ============

describe("translateWeather（英文描述 → 中文）", () => {
  it("常见描述映射", () => {
    expect(translateWeather("Patchy rain nearby")).toBe("局部阵雨");
    expect(translateWeather("Sunny")).toBe("晴");
    expect(translateWeather("Clear")).toBe("晴");
    expect(translateWeather("Overcast")).toBe("阴");
    expect(translateWeather("cloudy")).toBe("多云");
    expect(translateWeather("Smoky haze")).toBe("霾");
    expect(translateWeather("Aurora visible")).toBe("Aurora visible"); // 未知描述原样返回
  });
});

describe("weatherTool（wttr.in 解析）", () => {
  const registry = new ToolRegistry().register(weatherTool);

  it("解析 wttr.in JSON 为中文摘要", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(wttrResponse()));
    const result = await registry.call("weather", '{"city":"北京"}');
    expect(result).toContain("北京 当前天气：晴，气温 27°C");
    expect(result).toContain("未来 2 天预报");
    expect(result).toContain("局部阵雨");
  });

  it("HTTP 错误返回 Error 文本（模型可自纠错）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 500 })));
    const result = await registry.call("weather", '{"city":"北京"}');
    expect(result).toContain("Error");
    expect(result).toContain("500");
  });

  it("网络错误不抛异常", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const result = await registry.call("weather", '{"city":"北京"}');
    expect(result).toContain("Error");
  });
});

describe("景点搜索（内置离线数据 + SerpApi 双路径）", () => {
  it("内置数据按偏好过滤", () => {
    const history = searchBuiltInAttractions("北京", "历史文化景点");
    expect(history.map((a) => a.name)).toContain("故宫博物院");
    expect(history.map((a) => a.name)).not.toContain("南锣鼓巷"); // 美食类被过滤
    const food = searchBuiltInAttractions("北京市", "美食");
    expect(food.map((a) => a.name)).toContain("南锣鼓巷");
    expect(searchBuiltInAttractions("亚特兰蒂斯", "景点")).toEqual([]);
  });

  it("无 key 时工具回退到内置数据", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "");
    const registry = new ToolRegistry().register(attractionSearchTool);
    const result = await registry.call(
      "search_attractions",
      '{"query":"历史文化","city":"北京"}',
    );
    expect(result).toContain("故宫博物院");
    expect(result).toContain("内置离线数据");
  });

  it("配置 key 后走 SerpApi 真实搜索", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            organic_results: [
              { title: "故宫博物院 - 门票预约", snippet: "故宫门票 60 元，需提前预约。" },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const registry = new ToolRegistry().register(attractionSearchTool);
    const result = await registry.call(
      "search_attractions",
      '{"query":"历史文化","city":"北京"}',
    );
    expect(result).toContain("[1] 故宫博物院");
    expect(result).toContain("60 元");
  });
});

// ============ Mock 模式全流程 ============

describe("Mock 模式全流程：规划 → 工具调用 → 结构化行程", () => {
  it("完整走通 Plan-and-Solve 并解析出 TripPlan", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "");
    const fetchMock = vi.fn().mockResolvedValue(wttrResponse());
    vi.stubGlobal("fetch", fetchMock);

    const agent = new TravelPlannerAgent(new MockLlmClient());
    const result = await agent.planTrip(makeRequest());

    // Planner 生成 4 步计划
    expect(result.plan).toHaveLength(4);
    expect(result.plan[0]).toContain("天气");
    expect(result.steps).toHaveLength(4);

    // 三步工具调用真实执行：weather（fetch wttr.in）、search（内置数据）、calculator
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("wttr.in");
    expect(result.steps[1]?.result).toContain("故宫博物院"); // 内置景点数据
    expect(result.steps[2]?.result).toContain("预算计算完成"); // calculatorTool 执行

    // 最终答案解析为结构化 TripPlan（原书 Pydantic 的职责）
    expect(result.usedFallback).toBe(false);
    expect(result.rawAnswer).toContain("```json");
    expect(result.tripPlan.city).toBe("北京");
    expect(result.tripPlan.days).toHaveLength(3);
    expect(result.tripPlan.days[0]?.attractions).toHaveLength(2);
    expect(result.tripPlan.budget?.total).toBe(145 + 700 + 360 + 90);
    expect(result.tripPlan.weather_info).toHaveLength(3);
  });

  it("城市与天数从请求中提取（mock 计划随输入变化）", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(wttrResponse()));
    const agent = new TravelPlannerAgent(new MockLlmClient());
    const result = await agent.planTrip(makeRequest({ city: "上海", travelDays: 2 }));
    expect(result.tripPlan.city).toBe("上海");
    expect(result.tripPlan.days).toHaveLength(2);
  });

  it("非法请求直接抛错，不发起 LLM 调用", async () => {
    const agent = new TravelPlannerAgent(new MockLlmClient());
    await expect(agent.planTrip(makeRequest({ travelDays: 0 }))).rejects.toThrow("旅行需求不合法");
  });

  it("LLM 输出无法解析时回退到兜底计划", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(wttrResponse()));
    const llm = new MockLlmClient();
    // 篡改 mock 的最终答案：返回无法解析的文本
    vi.spyOn(llm, "chat").mockResolvedValue({
      id: "mock",
      choices: [{ index: 0, message: { role: "assistant", content: "抱歉，我无法生成 JSON。" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    const agent = new TravelPlannerAgent(llm);
    const result = await agent.planTrip(makeRequest());
    expect(result.usedFallback).toBe(true);
    expect(result.tripPlan.days).toHaveLength(3);
    expect(result.tripPlan.overall_suggestions).toContain("兜底");
  });
});
