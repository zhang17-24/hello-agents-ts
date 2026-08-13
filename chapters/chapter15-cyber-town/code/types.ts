/**
 * 第 15 章 赛博小镇：公共数据结构
 *
 * 对应原书 backend/models.py + agents.py 中的 NPC_ROLES 配置，
 * 并在此基础上补充了多智能体模拟（Generative Agents 论文）所需的
 * 记忆（时间戳/重要性）、每日计划、模拟时钟与事件类型。
 *
 * 纯类型/常量定义，无运行时依赖。
 */

/** 好感度五级划分（原书 15.3.1） */
export type AffinityLevel = "陌生" | "熟悉" | "友好" | "亲密" | "挚友";

/** 情感倾向 */
export type Sentiment = "positive" | "neutral" | "negative";

/**
 * 记忆三层架构：
 * - perceptual：感知记忆 —— 观察流，居民每时每刻感知到的原始事件；
 * - working：    工作记忆 —— 短期，容量有限、过期自动清理（原书 WorkingMemory）；
 * - longterm：   长期记忆 —— 重要记忆沉淀后的持久存储（原书 EpisodicMemory）。
 */
export type MemoryType = "perceptual" | "working" | "longterm";

/** 模拟时间：第几天 + 当天第几个时段 */
export interface SimTime {
  /** 从 1 开始 */
  day: number;
  /** 0..TIME_SLOTS.length-1 */
  slotIndex: number;
}

/** 一条记忆：带时间戳与重要性，供检索评分 */
export interface Memory {
  id: number;
  type: MemoryType;
  content: string;
  /** 重要性 0-1：越高越可能沉淀为长期记忆，检索时权重也越大 */
  importance: number;
  /** 记忆发生时的模拟时间 */
  time: SimTime;
  /** 附加信息 */
  meta: MemoryMeta;
}

export interface MemoryMeta {
  /** 事件来源：说话人 */
  speaker?: string;
  /** 事件类型：action / dialogue / plan / perception */
  kind?: string;
  /** 对话对象 */
  partner?: string;
}

/** 居民（Agent）的角色配置，对应原书 NPC_ROLES */
export interface ResidentConfig {
  id: string;
  name: string;
  role: string;
  /** 常驻地点（原书 location） */
  location: string;
  /** 默认活动（原书 activity） */
  activity: string;
  personality: string;
  expertise: string;
  style: string;
  hobbies: string;
}

/** 每日计划中的一项：时段 + 活动（Generative Agents 论文的 plan 概念） */
export interface PlanItem {
  /** 形如 "10:00" */
  time: string;
  activity: string;
}

/** 一天中的一个时段 */
export interface TimeSlotDef {
  key: string;
  label: string;
  hour: string;
  context: string;
}

/** 情感分析结果（LLM 版与规则版共用） */
export interface SentimentResult {
  /** 好感度变化量，已限制在 [-8, +8] */
  change: number;
  sentiment: Sentiment;
  reason: string;
}

/** 一次好感度更新的完整结果 */
export interface AffinityUpdateResult {
  /** 好感度的拥有者（谁对谁的好感变了） */
  judgeId: string;
  /** 说话的人（judge 对 speaker 的好感变化） */
  speakerId: string;
  oldScore: number;
  newScore: number;
  /** 实际变化量（newScore - oldScore，含截断） */
  change: number;
  oldLevel: AffinityLevel;
  newLevel: AffinityLevel;
  reason: string;
  sentiment: Sentiment;
  /** 两人累计互动次数 */
  interactionCount: number;
}

/** 一天结束时的关系快照 */
export interface AffinitySnapshot {
  judgeId: string;
  targetId: string;
  score: number;
  level: AffinityLevel;
  interactions: number;
}

/** 一天结束时某个居民的记忆概况 */
export interface ResidentMemorySnapshot {
  residentId: string;
  perceptual: number;
  working: number;
  longTerm: number;
  /** 最新沉淀的长期记忆（最多 2 条） */
  notable: string[];
}

/** 一天结束时的汇总信息 */
export interface TownSummary {
  day: number;
  /** 好感度矩阵：judge 对 target 的好感 */
  relations: AffinitySnapshot[];
  memories: ResidentMemorySnapshot[];
}

/** 小镇运行中产生的事件（供 CLI 渲染） */
export type TownEvent =
  | { kind: "system"; message: string }
  | { kind: "day"; day: number }
  | { kind: "slot"; slot: TimeSlotDef }
  | { kind: "plan"; residentId: string; plan: PlanItem[] }
  | { kind: "action"; residentId: string; action: string }
  | { kind: "background"; lines: Record<string, string> }
  | {
      kind: "dialogue";
      speakerId: string;
      listenerId: string;
      speakerLine: string;
      listenerLine: string;
      /** 回复前从记忆中检索到的条数 */
      retrievedCount: number;
    }
  | { kind: "affinity"; update: AffinityUpdateResult }
  | { kind: "consolidate"; residentId: string; newLongTermCount: number; total: number }
  | { kind: "summary"; summary: TownSummary };
