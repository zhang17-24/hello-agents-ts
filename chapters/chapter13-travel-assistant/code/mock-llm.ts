/**
 * 第 13 章：脚本化 Mock LLM 客户端
 *
 * 教学与演示用途：不需要任何 API key，也能完整走通
 * 「规划 → 执行（工具调用）→ 输出」的 Plan-and-Solve 全流程。
 *
 * 设计要点：
 *   - 实现与 LlmClient 相同的公开接口（chat / chatStream / chatJSON / config），
 *     因此可以直接传给 PlanSolveAgent（TS 结构化类型兼容）；
 *   - 不联网、无随机性：根据「对话状态」返回预设响应——
 *     - chatJSON  → 返回预设的 4 步计划（Planner 阶段）；
 *     - chat      → 按「第 N 步 + 是否已有工具结果」决定返回
 *                   工具调用、步骤小结或最终行程 JSON（Solver 阶段）；
 *   - 第 1/2/3 步分别发起 weather / search_attractions / calculator 工具调用，
 *     工具本身是真实执行（weather 真实请求 wttr.in），
 *     只是 LLM 的「大脑」部分被脚本替代。
 *
 * Mock 预设的是「北京三日游」风格的行程内容（内置景点池），
 * 城市、日期、天数会从用户输入中提取并填充，见各辅助函数。
 */

import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  LlmConfig,
  ToolCall,
} from "../../../src/index.js";

// ============ Mock 预设内容 ============

interface MockAttraction {
  name: string;
  ticket: number;
}

/** 内置景点池（北京主题，循环取用） */
const MOCK_POOL: MockAttraction[] = [
  { name: "故宫博物院", ticket: 60 },
  { name: "天坛公园", ticket: 15 },
  { name: "颐和园", ticket:30 },
  { name: "八达岭长城", ticket: 40 },
  { name: "中国国家博物馆", ticket: 0 },
  { name: "南锣鼓巷", ticket: 0 },
];

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

/** 从对话中提取城市 / 日期 / 天数（planTrip 构建的查询格式固定，正则可靠） */
function extract(msgs: ChatMessage[], re: RegExp): string | undefined {
  for (const m of msgs) {
    if (m.role !== "user") continue;
    const hit = re.exec(m.content);
    if (hit?.[1]) return hit[1];
  }
  return undefined;
}

function getCity(msgs: ChatMessage[]): string {
  return extract(msgs, /目的地[:：]\s*([^\s，,]+)/) ?? "北京";
}

function getStartDate(msgs: ChatMessage[]): string {
  return extract(msgs, /日期[:：]\s*(\d{4}-\d{2}-\d{2})/) ?? addDays(new Date().toISOString().slice(0, 10), 7);
}

function getTravelDays(msgs: ChatMessage[]): number {
  const raw = extract(msgs, /天数[:：]\s*(\d+)/);
  const n = raw ? Number(raw) : 3;
  return Math.min(Math.max(Number.isFinite(n) ? n : 3, 1), 5);
}

// ============ 响应构造 ============

function textResponse(content: string): ChatResponse {
  return {
    id: "mock-chat",
    model: "mock-model",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  };
}

function toolCallResponse(call: ToolCall): ChatResponse {
  return {
    id: "mock-chat",
    model: "mock-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "", tool_calls: [call] },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  };
}

function makeToolCall(name: string, args: Record<string, unknown>): ToolCall {
  return {
    id: `mock_call_${name}_${Math.random().toString(36).slice(2, 8)}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

// ============ 各步骤的预设行为 ============

interface MockBudgetNumbers {
  tickets: number;
  hotels: number;
  meals: number;
  transport: number;
}

function budgetFor(days: number): MockBudgetNumbers {
  let tickets = 0;
  for (let i = 0; i < days; i++) {
    tickets += (MOCK_POOL[(i * 2) % MOCK_POOL.length]?.ticket ?? 0) + (MOCK_POOL[(i * 2 + 1) % MOCK_POOL.length]?.ticket ?? 0);
  }
  const hotels = 350 * Math.max(1, days - 1); // 3 天 2 晚；不足 2 天按 1 晚计
  const meals = 120 * days;
  const transport = 30 * days;
  return { tickets, hotels, meals, transport };
}

/** Planner 阶段：返回预设的 4 步计划 */
function buildPlanSteps(msgs: ChatMessage[]): string[] {
  const city = getCity(msgs);
  return [
    `查询${city}旅行期间的天气情况`,
    `搜索${city}的景点信息（结合用户偏好）`,
    `计算${city}行程的预算明细`,
    `汇总以上信息，生成${city}的完整行程计划 JSON`,
  ];
}

/** Solver 阶段：按步骤返回工具调用 */
function toolCallForStep(step: number, msgs: ChatMessage[]): ToolCall | null {
  const city = getCity(msgs);
  const b = budgetFor(getTravelDays(msgs));
  switch (step) {
    case 1:
      return makeToolCall("weather", { city });
    case 2:
      return makeToolCall("search_attractions", { query: `${city} 景点`, city });
    case 3:
      return makeToolCall("calculator", {
        expression: `${b.tickets} + ${b.hotels} + ${b.meals} + ${b.transport}`,
      });
    default:
      return null; // 第 4 步及以后：直接给出小结，不再调用工具
  }
}

/** Solver 阶段：工具执行完毕后返回的步骤小结 */
function stepSummaryForStep(step: number, msgs: ChatMessage[]): string {
  const city = getCity(msgs);
  const b = budgetFor(getTravelDays(msgs));
  switch (step) {
    case 1:
      return `已获取${city}未来三天天气：以晴和多云为主，白天 24~33°C、夜间 16~22°C，适合出行，注意防晒补水。`;
    case 2:
      return `已获取${city}景点列表：故宫博物院（60元）、天坛公园（15元）、颐和园（30元）、八达岭长城（40元）等。`;
    case 3:
      return `预算计算完成：门票 ${b.tickets} + 酒店 ${b.hotels} + 餐饮 ${b.meals} + 交通 ${b.transport} = ${b.tickets + b.hotels + b.meals + b.transport} 元。`;
    case 4:
      return "信息收集完毕，可以生成最终行程。";
    default:
      return `第 ${step} 步完成。`;
  }
}

/** 最终答案：动态生成一份完整的 TripPlan JSON（```json 代码块包裹，模拟真实模型输出） */
function buildFinalTripPlan(msgs: ChatMessage[]): string {
  const city = getCity(msgs);
  const startDate = getStartDate(msgs);
  const days = getTravelDays(msgs);
  const b = budgetFor(days);

  const dayPlans = Array.from({ length: days }, (_, i) => {
    const a1 = MOCK_POOL[(i * 2) % MOCK_POOL.length] ?? MOCK_POOL[0]!;
    const a2 = MOCK_POOL[(i * 2 + 1) % MOCK_POOL.length] ?? MOCK_POOL[1]!;
    // 3 天行程只有 2 晚：最后一天不安排酒店（与 budgetFor 的酒店费用口径一致）
    const hasHotel = days === 1 || i < days - 1;
    return {
      date: addDays(startDate, i),
      day_index: i,
      description: `第${i + 1}天：游览${a1.name}与${a2.name}`,
      transportation: "公共交通",
      accommodation: "经济型酒店",
      hotel: hasHotel ? {
        name: `如家快捷酒店（${city}店）`,
        address: `${city}市中心`,
        location: { longitude: 116.4 + i * 0.01, latitude: 39.9 + i * 0.01 },
        price_range: "300-400元",
        rating: "4.5",
        distance: "距市中心2公里",
        type: "经济型酒店",
        estimated_cost: 350,
      } : undefined,
      attractions: [
        {
          name: a1.name,
          address: `${city}市景区内`,
          location: { longitude: 116.39 + i * 0.02, latitude: 39.91 + i * 0.02 },
          visit_duration: 150,
          description: `${a1.name}是${city}的代表性景点（mock 预设内容）。`,
          category: "景点",
          ticket_price: a1.ticket,
        },
        {
          name: a2.name,
          address: `${city}市景区内`,
          location: { longitude: 116.4 + i * 0.02, latitude: 39.92 + i * 0.02 },
          visit_duration: 120,
          description: `${a2.name}适合安排在${a1.name}之后游览（mock 预设内容）。`,
          category: "景点",
          ticket_price: a2.ticket,
        },
      ],
      meals: [
        { type: "breakfast", name: "酒店早餐", description: "自助早餐", estimated_cost: 20 },
        { type: "lunch", name: "景区附近餐馆", description: "当地特色菜", estimated_cost: 40 },
        { type: "dinner", name: "市中心餐厅", description: "晚餐推荐", estimated_cost: 60 },
      ],
    };
  });

  const plan = {
    city,
    start_date: startDate,
    end_date: addDays(startDate, days - 1),
    days: dayPlans,
    weather_info: Array.from({ length: Math.min(days, 3) }, (_, i) => ({
      date: addDays(startDate, i),
      day_weather: i % 2 === 0 ? "晴" : "多云",
      night_weather: i % 2 === 0 ? "多云" : "晴",
      day_temp: 28 + i,
      night_temp: 18 + i,
      wind_direction: "南风",
      wind_power: "1-3级",
    })),
    overall_suggestions: `${city}近期天气适宜出行，建议提前预约热门景点门票，早晚温差较大请备一件外套。`,
    budget: {
      total_attractions: b.tickets,
      total_hotels: b.hotels,
      total_meals: b.meals,
      total_transportation: b.transport,
      total: b.tickets + b.hotels + b.meals + b.transport,
    },
  };
  return "```json\n" + JSON.stringify(plan, null, 2) + "\n```";
}

// ============ Mock 客户端 ============

/**
 * 脚本化 LLM 客户端：公开接口与 LlmClient 完全一致（结构化类型兼容），
 * 因此可以无缝传入 PlanSolveAgent / ReActAgent。
 */
export class MockLlmClient {
  readonly config: Required<Pick<LlmConfig, "baseUrl" | "apiKey" | "model" | "timeoutMs" | "maxRetries">>;

  constructor() {
    this.config = {
      baseUrl: "mock://local",
      apiKey: "mock-key",
      model: "mock-model",
      timeoutMs: 60_000,
      maxRetries: 0,
    };
  }

  /** 非流式补全：按对话状态返回预设响应 */
  async chat(request: ChatRequest): Promise<ChatResponse> {
    const { messages } = request;
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const hasToolResult = messages.some((m) => m.role === "tool");
    const stepMatch = /请执行第\s*(\d+)\s*步/.exec(lastUser?.content ?? "");

    // 最终汇总请求（「请基于以上各步骤的结果…」）→ 返回完整行程 JSON
    if (!stepMatch) {
      return textResponse(buildFinalTripPlan(messages));
    }
    const step = Number(stepMatch[1]);
    // 第一步：发起工具调用（第 4 步不需要工具，直接小结）
    if (!hasToolResult) {
      const call = toolCallForStep(step, messages);
      return call ? toolCallResponse(call) : textResponse(stepSummaryForStep(step, messages));
    }
    // 第二步：工具结果已在上下文中 → 给出步骤小结，结束本步
    return textResponse(stepSummaryForStep(step, messages));
  }

  /** 流式补全：mock 不模拟增量，一次性回调完整内容 */
  async chatStream(request: ChatRequest, onChunk?: (delta: string) => void): Promise<ChatResponse> {
    const res = await this.chat(request);
    const content = res.choices[0]?.message.content;
    if (content) onChunk?.(content);
    return res;
  }

  /** JSON 模式：Planner 阶段返回预设计划 */
  async chatJSON<T>(request: ChatRequest): Promise<T> {
    return { steps: buildPlanSteps(request.messages) } as T;
  }
}
