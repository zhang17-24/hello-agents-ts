/**
 * 第 13 章：旅行助手数据模型与校验
 *
 * 对应原书 backend/app/models/schemas.py 的 TS 移植。
 * 原书用 Pydantic 做数据验证（类型检查、范围校验、字段转换），
 * TS 版用 interface + 手写运行时校验函数实现同样的职责：
 *   - interface 提供编译期类型安全（IDE 补全、拼写检查）
 *   - validateTripRequest / normalizeTripPlan 提供运行期校验
 *     （LLM 输出不可信，必须像 Pydantic 一样在边界处把关）
 *
 * 命名约定：TripRequest 使用 camelCase（应用内部）；
 * TripPlan / DayPlan / Attraction 等使用 snake_case，
 * 与 LLM 输出的 JSON 字段（原书 PLANNER_AGENT_PROMPT 定义的格式）保持一致。
 */

// ============ 请求模型（应用层） ============

export interface TripRequest {
  /** 目的地城市，如「北京」 */
  city: string;
  /** 开始日期 YYYY-MM-DD */
  startDate: string;
  /** 结束日期 YYYY-MM-DD */
  endDate: string;
  /** 旅行天数（1-30） */
  travelDays: number;
  /** 交通方式，如「公共交通」 */
  transportation: string;
  /** 住宿偏好，如「经济型酒店」 */
  accommodation: string;
  /** 旅行偏好标签，如 ["历史文化", "美食"] */
  preferences: string[];
  /** 预算档位，如「中等」「2000元以内」 */
  budget?: string;
  /** 额外要求 */
  freeTextInput?: string;
}

/** 校验旅行请求，返回错误列表（空数组表示合法）。对应 Pydantic 的 ge/le 约束 */
export function validateTripRequest(req: TripRequest): string[] {
  const errors: string[] = [];
  if (!req.city.trim()) errors.push("目的地城市不能为空");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.startDate)) errors.push("开始日期格式应为 YYYY-MM-DD");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.endDate)) errors.push("结束日期格式应为 YYYY-MM-DD");
  if (req.endDate < req.startDate) errors.push("结束日期不能早于开始日期");
  if (!Number.isInteger(req.travelDays) || req.travelDays < 1 || req.travelDays > 30) {
    errors.push("旅行天数应为 1-30 的整数");
  }
  return errors;
}

// ============ 响应模型（与 LLM 输出 JSON 对齐，snake_case） ============

export interface Location {
  /** 经度 */
  longitude: number;
  /** 纬度 */
  latitude: number;
}

export interface Attraction {
  name: string;
  address: string;
  location: Location;
  /** 建议游览时间（分钟） */
  visit_duration: number;
  description: string;
  category?: string;
  rating?: number;
  image_url?: string;
  /** 门票价格（元） */
  ticket_price: number;
}

export interface Meal {
  /** breakfast / lunch / dinner / snack */
  type: string;
  name: string;
  address?: string;
  location?: Location;
  description?: string;
  /** 预估费用（元） */
  estimated_cost: number;
}

export interface Hotel {
  name: string;
  address?: string;
  location?: Location;
  price_range?: string;
  rating?: string;
  distance?: string;
  type?: string;
  /** 预估费用（元/晚） */
  estimated_cost: number;
}

export interface DayPlan {
  /** YYYY-MM-DD */
  date: string;
  /** 第几天（从 0 开始） */
  day_index: number;
  description: string;
  transportation: string;
  accommodation: string;
  hotel?: Hotel;
  attractions: Attraction[];
  meals: Meal[];
}

export interface WeatherInfo {
  date: string;
  day_weather: string;
  night_weather: string;
  /** 白天温度（摄氏度，纯数字） */
  day_temp: number;
  /** 夜间温度（摄氏度，纯数字） */
  night_temp: number;
  wind_direction: string;
  wind_power: string;
}

export interface Budget {
  /** 景点门票总费用 */
  total_attractions: number;
  /** 酒店总费用 */
  total_hotels: number;
  /** 餐饮总费用 */
  total_meals: number;
  /** 交通总费用 */
  total_transportation: number;
  /** 总费用 */
  total: number;
}

export interface TripPlan {
  city: string;
  start_date: string;
  end_date: string;
  days: DayPlan[];
  weather_info: WeatherInfo[];
  overall_suggestions: string;
  budget?: Budget;
}

// ============ 运行时校验（Pydantic 的 TS 替代品） ============

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

/**
 * 解析温度：对应原书 WeatherInfo 的 field_validator。
 * "16°C" / "25℃" / "18°" → 16 / 25 / 18；非法输入返回 0（容错）。
 * 外部 API / LLM 返回的温度格式五花八门，必须在边界处统一成数字。
 */
export function parseTemperature(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return 0;
  const cleaned = value.replace(/°C/gi, "").replace(/℃/g, "").replace(/°/g, "").trim();
  if (cleaned === "") return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normalizeLocation(raw: unknown): Location {
  const rec = isRecord(raw) ? raw : {};
  return {
    longitude: asNumber(rec["longitude"] ?? rec["lng"]),
    latitude: asNumber(rec["latitude"] ?? rec["lat"]),
  };
}

function normalizeAttraction(raw: unknown): Attraction | null {
  if (!isRecord(raw)) return null;
  const name = asString(raw["name"]).trim();
  if (!name) return null;
  return {
    name,
    address: asString(raw["address"]),
    location: normalizeLocation(raw["location"]),
    visit_duration: Math.max(1, asNumber(raw["visit_duration"], 60)),
    description: asString(raw["description"]),
    category: isRecord(raw) && raw["category"] !== undefined ? asString(raw["category"]) : undefined,
    rating: isRecord(raw) && raw["rating"] !== undefined ? asNumber(raw["rating"]) : undefined,
    image_url: isRecord(raw) && raw["image_url"] !== undefined ? asString(raw["image_url"]) : undefined,
    ticket_price: asNumber(raw["ticket_price"]),
  };
}

function normalizeMeal(raw: unknown): Meal | null {
  if (!isRecord(raw)) return null;
  const name = asString(raw["name"]).trim();
  if (!name) return null;
  return {
    type: asString(raw["type"], "lunch"),
    name,
    address: isRecord(raw) && raw["address"] !== undefined ? asString(raw["address"]) : undefined,
    location: isRecord(raw) && raw["location"] !== undefined ? normalizeLocation(raw["location"]) : undefined,
    description: isRecord(raw) && raw["description"] !== undefined ? asString(raw["description"]) : undefined,
    estimated_cost: asNumber(raw["estimated_cost"]),
  };
}

function normalizeHotel(raw: unknown): Hotel | undefined {
  if (!isRecord(raw)) return undefined;
  const name = asString(raw["name"]).trim();
  if (!name) return undefined;
  return {
    name,
    address: isRecord(raw) && raw["address"] !== undefined ? asString(raw["address"]) : undefined,
    location: isRecord(raw) && raw["location"] !== undefined ? normalizeLocation(raw["location"]) : undefined,
    price_range: isRecord(raw) && raw["price_range"] !== undefined ? asString(raw["price_range"]) : undefined,
    rating: isRecord(raw) && raw["rating"] !== undefined ? asString(raw["rating"]) : undefined,
    distance: isRecord(raw) && raw["distance"] !== undefined ? asString(raw["distance"]) : undefined,
    type: isRecord(raw) && raw["type"] !== undefined ? asString(raw["type"]) : undefined,
    estimated_cost: asNumber(raw["estimated_cost"]),
  };
}

function normalizeDayPlan(raw: unknown, index: number): DayPlan | null {
  if (!isRecord(raw)) return null;
  const date = asString(raw["date"]);
  if (!date) return null;
  const attractions: Attraction[] = [];
  if (Array.isArray(raw["attractions"])) {
    for (const item of raw["attractions"]) {
      const a = normalizeAttraction(item);
      if (a) attractions.push(a);
    }
  }
  const meals: Meal[] = [];
  if (Array.isArray(raw["meals"])) {
    for (const item of raw["meals"]) {
      const m = normalizeMeal(item);
      if (m) meals.push(m);
    }
  }
  return {
    date,
    day_index: asNumber(raw["day_index"], index),
    description: asString(raw["description"]),
    transportation: asString(raw["transportation"]),
    accommodation: asString(raw["accommodation"]),
    hotel: normalizeHotel(raw["hotel"]),
    attractions,
    meals,
  };
}

function normalizeWeather(raw: unknown): WeatherInfo | null {
  if (!isRecord(raw)) return null;
  const date = asString(raw["date"]);
  if (!date) return null;
  return {
    date,
    day_weather: asString(raw["day_weather"]),
    night_weather: asString(raw["night_weather"]),
    day_temp: parseTemperature(raw["day_temp"]),
    night_temp: parseTemperature(raw["night_temp"]),
    wind_direction: asString(raw["wind_direction"]),
    wind_power: asString(raw["wind_power"]),
  };
}

function normalizeBudget(raw: unknown): Budget | undefined {
  if (!isRecord(raw)) return undefined;
  const total_attractions = asNumber(raw["total_attractions"]);
  const total_hotels = asNumber(raw["total_hotels"]);
  const total_meals = asNumber(raw["total_meals"]);
  const total_transportation = asNumber(raw["total_transportation"]);
  return {
    total_attractions,
    total_hotels,
    total_meals,
    total_transportation,
    total: asNumber(raw["total"], total_attractions + total_hotels + total_meals + total_transportation),
  };
}

/**
 * 把 LLM 返回的任意 JSON 规范化成 TripPlan（Pydantic 的职责）。
 * 逐字段校验 + 容错转换：缺字段补默认值、温度字符串转数字、
 * 非法条目直接丢弃。任何一层失败返回 null，由调用方走备用方案。
 */
export function normalizeTripPlan(raw: unknown): TripPlan | null {
  if (!isRecord(raw)) return null;
  const city = asString(raw["city"]).trim();
  if (!city) return null;
  const days: DayPlan[] = [];
  if (Array.isArray(raw["days"])) {
    raw["days"].forEach((item, i) => {
      const d = normalizeDayPlan(item, i);
      if (d) days.push(d);
    });
  }
  if (days.length === 0) return null;
  const weather: WeatherInfo[] = [];
  if (Array.isArray(raw["weather_info"])) {
    for (const item of raw["weather_info"]) {
      const w = normalizeWeather(item);
      if (w) weather.push(w);
    }
  }
  const plan: TripPlan = {
    city,
    start_date: asString(raw["start_date"]),
    end_date: asString(raw["end_date"]),
    days,
    weather_info: weather,
    overall_suggestions: asString(raw["overall_suggestions"]),
  };
  const budget = normalizeBudget(raw["budget"]);
  if (budget) plan.budget = budget;
  return plan;
}

/**
 * 从 LLM 回复文本中解析 TripPlan。对应原书 _parse_response：
 * 依次尝试 ```json 代码块、裸 ``` 代码块、裸 JSON 对象。
 */
export function parseTripPlan(text: string): TripPlan | null {
  let jsonStr = "";
  if (text.includes("```json")) {
    const start = text.indexOf("```json") + "```json".length;
    const end = text.indexOf("```", start);
    jsonStr = (end >= 0 ? text.slice(start, end) : text.slice(start)).trim();
  } else if (text.includes("```")) {
    const start = text.indexOf("```") + 3;
    const end = text.indexOf("```", start);
    jsonStr = (end >= 0 ? text.slice(start, end) : text.slice(start)).trim();
  } else {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    jsonStr = start >= 0 && end > start ? text.slice(start, end + 1) : "";
  }
  if (!jsonStr) return null;
  try {
    return normalizeTripPlan(JSON.parse(jsonStr));
  } catch {
    return null;
  }
}

// ============ 备用计划（原书 _create_fallback_plan 的移植） ============

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

/**
 * 当 LLM 输出无法解析时生成兜底计划，保证应用不崩溃。
 * 原书同款逻辑：每天 2 个占位景点 + 早中晚三餐。
 */
export function createFallbackPlan(request: TripRequest): TripPlan {
  const days: DayPlan[] = [];
  for (let i = 0; i < request.travelDays; i++) {
    const date = addDays(request.startDate, i);
    const attractions: Attraction[] = [1, 2].map((j) => ({
      name: `${request.city}景点${i + 1}-${j}`,
      address: `${request.city}市`,
      location: { longitude: 116.4 + i * 0.01 + j * 0.005, latitude: 39.9 + i * 0.01 + j * 0.005 },
      visit_duration: 120,
      description: `这是${request.city}的著名景点（兜底数据，建议重新规划）`,
      category: "景点",
      ticket_price: 0,
    }));
    days.push({
      date,
      day_index: i,
      description: `第${i + 1}天行程（兜底方案）`,
      transportation: request.transportation,
      accommodation: request.accommodation,
      attractions,
      meals: [
        { type: "breakfast", name: `第${i + 1}天早餐`, description: "当地特色早餐", estimated_cost: 20 },
        { type: "lunch", name: `第${i + 1}天午餐`, description: "午餐推荐", estimated_cost: 40 },
        { type: "dinner", name: `第${i + 1}天晚餐`, description: "晚餐推荐", estimated_cost: 60 },
      ],
    });
  }
  return {
    city: request.city,
    start_date: request.startDate,
    end_date: request.endDate,
    days,
    weather_info: [],
    overall_suggestions: `这是为您规划的${request.city}${request.travelDays}日游行程（兜底方案），建议重新规划或提前查看各景点的开放时间。`,
  };
}

// ============ 预算计算（确定性代码，不让 LLM 心算） ============

/** 按交通方式估算每日交通费用（元），仅作教学演示用 */
const TRANSPORT_DAILY_COST: Array<[string, number]> = [
  ["包车", 300],
  ["自驾", 150],
  ["租车", 150],
  ["打车", 120],
  ["公共交通", 30],
  ["地铁", 30],
];

export function estimateDailyTransportCost(transportation: string): number {
  for (const [keyword, cost] of TRANSPORT_DAILY_COST) {
    if (transportation.includes(keyword)) return cost;
  }
  return 50;
}

/**
 * 根据行程内容汇总预算。LLM 在计划里给出的 budget 是「估算」，
 * 这里用确定性代码重新计算一遍——与 calculatorTool 同理：
 * 精确算术交给代码，不交给模型。
 */
export function computeBudget(plan: TripPlan): Budget {
  let total_attractions = 0;
  let total_hotels = 0;
  let total_meals = 0;
  let total_transportation = 0;
  for (const day of plan.days) {
    for (const a of day.attractions) total_attractions += a.ticket_price;
    for (const m of day.meals) total_meals += m.estimated_cost;
    if (day.hotel) total_hotels += day.hotel.estimated_cost;
    total_transportation += estimateDailyTransportCost(day.transportation);
  }
  return {
    total_attractions,
    total_hotels,
    total_meals,
    total_transportation,
    total: total_attractions + total_hotels + total_meals + total_transportation,
  };
}

// ============ 行程编辑（原书 13.6.3 前端编辑逻辑的纯函数移植） ============

/** 深拷贝行程。JS 对象是引用类型，直接赋值会让两个变量指向同一对象 */
export function cloneTripPlan(plan: TripPlan): TripPlan {
  return structuredClone(plan);
}

/**
 * 上移/下移景点。对应原书前端 moveAttraction：
 * 用解构赋值交换数组两个元素的位置，越界时不做任何事。
 */
export function moveAttraction(
  plan: TripPlan,
  dayIndex: number,
  attractionIndex: number,
  direction: "up" | "down",
): boolean {
  const day = plan.days[dayIndex];
  if (!day) return false;
  const attractions = day.attractions;
  const newIndex = direction === "up" ? attractionIndex - 1 : attractionIndex + 1;
  if (newIndex < 0 || newIndex >= attractions.length) return false;
  const a = attractions[attractionIndex];
  const b = attractions[newIndex];
  if (!a || !b) return false;
  [attractions[attractionIndex], attractions[newIndex]] = [b, a];
  return true;
}

/** 删除景点。对应原书前端 deleteAttraction（splice 实现） */
export function deleteAttraction(plan: TripPlan, dayIndex: number, attractionIndex: number): boolean {
  const day = plan.days[dayIndex];
  if (!day) return false;
  if (attractionIndex < 0 || attractionIndex >= day.attractions.length) return false;
  day.attractions.splice(attractionIndex, 1);
  return true;
}
