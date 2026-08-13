/**
 * 第 13 章：智能旅行助手 Agent
 *
 * 对应原书 backend/app/agents/trip_planner_agent.py 的 TS 移植。
 *
 * 原书用 4 个 SimpleAgent 串行协作（景点搜索 → 天气查询 → 酒店推荐 → 行程规划），
 * 每个 Agent 各自带提示词、用 [TOOL_CALL:...] 标记语法调工具。
 * TS 版改用核心库的 PlanSolveAgent 作为统一骨架：
 *   - Planner 阶段：LLM 把「规划一次旅行」分解为编号子步骤；
 *   - Solver 阶段：每一步是一个迷你 ReAct 循环（可调用工具），
 *     等价于把原书 4 个 Agent 的职责（搜景点/查天气/算预算/汇总）
 *     编排进同一个「计划-执行」流程里，避免 4 段提示词 + 4 次串行拼接。
 *
 * 系统提示词扮演「资深旅行规划师」角色，约束输出为固定 JSON 结构，
 * 由 types.ts 的 parseTripPlan 在边界处校验（替代原书 Pydantic）。
 */

import {
  LlmClient,
  PlanSolveAgent,
  ToolRegistry,
  calculatorTool,
} from "../../../src/index.js";
import type { PlanStep } from "../../../src/index.js";
import { attractionSearchTool, weatherTool } from "./tools.js";
import type { MockLlmClient } from "./mock-llm.js";
import {
  createFallbackPlan,
  parseTripPlan,
  validateTripRequest,
} from "./types.js";
import type { TripPlan, TripRequest } from "./types.js";

/** 多轮对话的一轮记录 */
export interface ChatTurn {
  question: string;
  answer: string;
}

export interface TripPlanningResult {
  /** Planner 生成的计划 */
  plan: string[];
  /** 每一步的执行轨迹 */
  steps: PlanStep[];
  /** LLM 原始最终答案 */
  rawAnswer: string;
  /** 解析后的结构化行程（解析失败时为兜底计划） */
  tripPlan: TripPlan;
  /** 是否使用了兜底计划（LLM 输出解析失败） */
  usedFallback: boolean;
  totalTokens: number;
}

/**
 * 系统提示词设计要点（原书 PLANNER_AGENT_PROMPT 的移植与扩展）：
 * 1. 角色：资深旅行规划师，让模型以专家口吻工作；
 * 2. 工作方式：必须按计划执行、必须用工具、不要编造；
 * 3. 输出格式：最终答案只输出一个 JSON 行程（结构即数据契约）；
 * 4. 规划要求：每天 2-3 个景点、三餐、酒店、纯数字温度、预算明细。
 */
export const TRAVEL_PLANNER_SYSTEM_PROMPT = `你是资深旅行规划师，拥有十年以上定制游经验。你的任务是为用户规划一份专业、可行、个性化的旅行计划。

【工作方式】
1. 严格按计划逐步执行，不要跳过步骤；
2. 需要天气信息时调用 weather 工具；需要景点信息时调用 search_attractions 工具；需要精确算术时调用 calculator 工具（不要心算）；
3. 景点必须来自工具搜索结果，不要凭空编造；
4. 结合用户偏好与预算档位安排行程，每天的景点之间距离合理、游览时间不冲突。

【最终输出格式】
最终答案必须且只能是一个 JSON 旅行计划，不要输出任何其他文字。结构如下：
{
  "city": "城市名称",
  "start_date": "YYYY-MM-DD",
  "end_date": "YYYY-MM-DD",
  "days": [
    {
      "date": "YYYY-MM-DD",
      "day_index": 0,
      "description": "第1天行程概述",
      "transportation": "交通方式",
      "accommodation": "住宿类型",
      "hotel": { "name": "...", "address": "...", "location": {"longitude": 0, "latitude": 0}, "price_range": "...", "rating": "...", "distance": "...", "type": "...", "estimated_cost": 350 },
      "attractions": [
        { "name": "...", "address": "...", "location": {"longitude": 0, "latitude": 0}, "visit_duration": 120, "description": "...", "category": "...", "ticket_price": 60 }
      ],
      "meals": [
        { "type": "breakfast", "name": "...", "description": "...", "estimated_cost": 20 },
        { "type": "lunch", "name": "...", "description": "...", "estimated_cost": 40 },
        { "type": "dinner", "name": "...", "description": "...", "estimated_cost": 60 }
      ]
    }
  ],
  "weather_info": [
    { "date": "YYYY-MM-DD", "day_weather": "晴", "night_weather": "多云", "day_temp": 28, "night_temp": 18, "wind_direction": "南风", "wind_power": "1-3级" }
  ],
  "overall_suggestions": "总体建议",
  "budget": {
    "total_attractions": 145,
    "total_hotels": 700,
    "total_meals": 360,
    "total_transportation": 90,
    "total": 1295
  }
}

【规划要求】
1. weather_info 必须包含每天的天气，温度是纯数字（不带 °C 等单位）；
2. 每天安排 2-3 个景点，考虑景点之间的距离和游览时间；
3. 每天必须包含早中晚三餐（type 为 breakfast/lunch/dinner）；
4. 每天推荐一个具体酒店，estimated_cost 为每晚预估费用；
5. budget 必须包含 total_attractions / total_hotels / total_meals / total_transportation / total 五项；
6. overall_suggestions 给出实用建议（穿衣、预约、交通提醒等）。`;

export class TravelPlannerAgent {
  /**
   * @param llm 真实模式传 LlmClient；mock 模式传 MockLlmClient。
   *            MockLlmClient 实现与 LlmClient 相同的公开接口（chat/chatJSON），
   *            但 TS 的 private 成员使两者名义上不兼容，这里做一次显式收窄
   *            （PlanSolveAgent 实际只使用 chat / chatJSON 两个公开方法）。
   */
  private readonly llm: LlmClient;

  constructor(llm: LlmClient | MockLlmClient) {
    this.llm = llm as LlmClient;
  }

  /** 注册旅行领域工具。weather/search 是本章新工具，calculator 复用核心库 */
  private buildTools(): ToolRegistry {
    return new ToolRegistry().registerAll([weatherTool, attractionSearchTool, calculatorTool]);
  }

  /**
   * 构建规划查询。对应原书 _build_planner_query：
   * 把用户需求（+ 多轮对话历史）组织成清晰有序的文本。
   */
  buildPlannerQuery(request: TripRequest, history: ChatTurn[] = []): string {
    const lines = [
      `请根据以下信息生成${request.city}的${request.travelDays}日旅行计划：`,
      "",
      "**用户需求：**",
      `- 目的地: ${request.city}`,
      `- 日期: ${request.startDate} 至 ${request.endDate}`,
      `- 天数: ${request.travelDays}天`,
      `- 偏好: ${request.preferences.length > 0 ? request.preferences.join("、") : "无"}`,
      `- 预算: ${request.budget ?? "中等"}`,
      `- 交通方式: ${request.transportation}`,
      `- 住宿类型: ${request.accommodation}`,
    ];
    if (request.freeTextInput) {
      lines.push(`- 额外要求: ${request.freeTextInput}`);
    }
    if (history.length > 0) {
      lines.push("", "**对话历史（此前已完成的规划与用户反馈）：**");
      for (const turn of history.slice(-3)) {
        lines.push(`- 用户: ${turn.question}`);
        lines.push(`- 助手: ${turn.answer.slice(0, 300)}`);
      }
      lines.push("请基于以上历史，结合用户的最新要求重新规划。");
    }
    return lines.join("\n");
  }

  /**
   * 生成旅行计划：Plan-and-Solve 骨架（规划 → 带工具的逐步执行 → 汇总），
   * 最终答案解析为结构化 TripPlan；解析失败时走兜底计划，保证应用不崩溃。
   */
  async planTrip(request: TripRequest, history: ChatTurn[] = []): Promise<TripPlanningResult> {
    const errors = validateTripRequest(request);
    if (errors.length > 0) {
      throw new Error(`旅行需求不合法：${errors.join("；")}`);
    }

    const agent = new PlanSolveAgent(this.llm, {
      systemPrompt: TRAVEL_PLANNER_SYSTEM_PROMPT,
      tools: this.buildTools(),
    });
    const result = await agent.run(this.buildPlannerQuery(request, history));

    const tripPlan = parseTripPlan(result.answer);
    if (!tripPlan) {
      return {
        plan: result.plan,
        steps: result.steps,
        rawAnswer: result.answer,
        tripPlan: createFallbackPlan(request),
        usedFallback: true,
        totalTokens: result.totalTokens,
      };
    }
    return {
      plan: result.plan,
      steps: result.steps,
      rawAnswer: result.answer,
      tripPlan,
      usedFallback: false,
      totalTokens: result.totalTokens,
    };
  }
}
