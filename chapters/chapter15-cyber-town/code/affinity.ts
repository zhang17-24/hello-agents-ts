/**
 * 第 15 章 赛博小镇：好感度系统（对应原书 relationship_manager.py）
 *
 * 五级好感度 + 情感分析 + 语气注入：
 * - 好感度 0-100，五级：陌生(0-20) 熟悉(21-40) 友好(41-60) 亲密(61-80) 挚友(81-100)；
 * - 每次对话后用情感分析判断说话人态度，自动调整好感度（原书用 LLM Analyzer
 *   Agent 输出 JSON，TS 版提供 LLM 版与规则版两种实现）；
 * - 好感度等级决定对话语气（get_affinity_modifier），注入系统提示词，
 *   让 NPC 的回复风格随关系变化。
 *
 * 规则版情感分析与好感度更新为纯逻辑，可直接本地实跑与单测。
 */
import type { AffinityLevel, AffinityUpdateResult, Sentiment, SentimentResult } from "./types.js";
import type { LlmClient } from "../../../src/index.js";

function clamp(score: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, score));
}

/** 五级好感度定义（原书 15.3.1 图 15.8） */
export const AFFINITY_LEVELS: ReadonlyArray<{
  level: AffinityLevel;
  min: number;
  max: number;
  tone: string;
}> = [
  { level: "陌生", min: 0, max: 20, tone: "冷淡疏离，不太愿意多说，回答简短" },
  { level: "熟悉", min: 21, max: 40, tone: "礼貌但略显生疏，回答简洁" },
  { level: "友好", min: 41, max: 60, tone: "礼貌友善，正常交流，保持专业" },
  { level: "亲密", min: 61, max: 80, tone: "友好热情，愿意多聊，会主动关心对方" },
  { level: "挚友", min: 81, max: 100, tone: "非常热情友好，像老朋友一样亲切，愿意分享私人话题" },
];

/** 根据分数获取好感度等级 */
export function getAffinityLevel(score: number): AffinityLevel {
  const s = clamp(score);
  for (const item of AFFINITY_LEVELS) {
    if (s <= item.max) return item.level;
  }
  return "挚友";
}

/** 获取等级 + 对话语气（对应原书 get_affinity_level + get_affinity_modifier） */
export function getAffinityTone(score: number): { level: AffinityLevel; tone: string } {
  const level = getAffinityLevel(score);
  const found = AFFINITY_LEVELS.find((x) => x.level === level);
  return { level, tone: found?.tone ?? AFFINITY_LEVELS[0]?.tone ?? "" };
}

/** 规则版情感分析：关键词判定态度（mock 模式与单测使用，纯逻辑） */
const POSITIVE_RULES: ReadonlyArray<[string, number]> = [
  ["谢谢", 5], ["感谢", 5], ["太棒", 5], ["厉害", 4], ["佩服", 4],
  ["好看", 3], ["优秀", 3], ["喜欢", 3], ["赞", 3], ["一起", 2],
  ["请教", 4], ["帮", 3], ["你好", 2], ["早上好", 2], ["晚上好", 2],
];
const NEGATIVE_RULES: ReadonlyArray<[string, number]> = [
  ["白痴", 8], ["废物", 8], ["混蛋", 8], ["闭嘴", 7], ["滚", 7],
  ["垃圾", 6], ["讨厌", 6], ["烦", 5], ["蠢", 5], ["差劲", 5],
  ["无聊", 4], ["批评", 4], ["失望", 4],
];

export function ruleBasedSentiment(speakerMessage: string, judgeReply: string): SentimentResult {
  let change = 0;
  for (const [word, delta] of NEGATIVE_RULES) {
    if (speakerMessage.includes(word)) change = Math.min(change, -delta);
  }
  for (const [word, delta] of POSITIVE_RULES) {
    if (speakerMessage.includes(word)) change = Math.max(change, delta);
  }
  // 回复内容对好感度的微调（对方道歉/开心）
  if (/抱歉|对不起|不好意思/.test(judgeReply)) change -= 1;
  if (/哈哈|开心|乐意|当然/.test(judgeReply)) change += 1;
  change = clamp(change, -8, 8);
  const reason = change > 2 ? "赞美/感谢" : change > 0 ? "友好问候" : change < 0 ? "态度不友好" : "普通交流";
  const sentiment: Sentiment = change > 0 ? "positive" : change < 0 ? "negative" : "neutral";
  return { change, sentiment, reason };
}

/** 情感分析器接口：输入说话人的话与回复，输出好感度变化建议 */
export type SentimentAnalyzer = (speakerMessage: string, judgeReply: string) => Promise<SentimentResult>;

/** LLM 版情感分析器的系统提示词（对应原书 analyzer_agent 的提示词） */
const ANALYZER_SYSTEM_PROMPT = `你是一个情感分析专家，负责分析对话中的情感倾向，判断是否应该改变好感度。

【好感度变化规则】
- 赞美、感谢、请教: +3 到 +8
- 友好问候、正常交流: +1 到 +3
- 普通闲聊、中性话题: 0
- 批评、质疑、不耐烦: -3 到 -8
- 侮辱、攻击、恶意: -8

【输出格式】(严格遵守JSON格式，不要添加任何其他文字)
{"should_change": true/false, "change_amount": -8到8之间的整数, "reason": "简短说明原因(10字以内)", "sentiment": "positive/neutral/negative"}`;

/**
 * 创建 LLM 版情感分析器（真实 API 模式使用）。
 * 原书用 SimpleAgent 分析对话文本，TS 版直接 chatJSON 结构化输出；
 * 解析失败时退回规则版，保证好感度系统永远可用。
 */
export function createLlmSentimentAnalyzer(llm: LlmClient): SentimentAnalyzer {
  return async (speakerMessage, judgeReply) => {
    try {
      const res = await llm.chatJSON<{
        should_change: boolean;
        change_amount: number;
        reason: string;
        sentiment: string;
      }>({
        messages: [
          { role: "system", content: ANALYZER_SYSTEM_PROMPT },
          {
            role: "user",
            content: `请分析以下对话:\n\n玩家: ${speakerMessage}\nNPC: ${judgeReply}\n\n请判断是否应该改变好感度，并给出变化量。`,
          },
        ],
        temperature: 0,
      });
      const sentiment: Sentiment =
        res.sentiment === "positive" || res.sentiment === "negative" ? res.sentiment : "neutral";
      const change = res.should_change ? clamp(Math.round(res.change_amount), -8, 8) : 0;
      return { change, sentiment, reason: res.reason || "普通交流" };
    } catch {
      return ruleBasedSentiment(speakerMessage, judgeReply);
    }
  };
}

export interface AffinityManagerOptions {
  /** 初始好感度（原书代码初始化为 50；教程叙事中刚认识是"陌生"，TS 版默认 10，可配置） */
  initialScore?: number;
  /** 情感分析器：默认规则版；真实模式传入 createLlmSentimentAnalyzer(llm) */
  analyzer?: SentimentAnalyzer;
}

/**
 * 好感度管理器（对应原书 RelationshipManager）。
 * 维护有向好感度：judge 对 speaker 的好感（原书中是 NPC 对玩家）。
 * TS 版把 (npc, player) 泛化为任意两个居民之间的有向关系。
 */
export class AffinityManager {
  private readonly scores = new Map<string, number>();
  private readonly interactions = new Map<string, number>();
  private readonly initialScore: number;
  private readonly analyzer: SentimentAnalyzer;

  constructor(options: AffinityManagerOptions = {}) {
    this.initialScore = options.initialScore ?? 10;
    this.analyzer = options.analyzer ?? (async (m, r) => ruleBasedSentiment(m, r));
  }

  private key(fromId: string, toId: string): string {
    return `${fromId}->${toId}`;
  }

  /** 获取 fromId 对 toId 的好感度（不存在时返回初始值，不写入） */
  getAffinity(fromId: string, toId: string): number {
    return this.scores.get(this.key(fromId, toId)) ?? this.initialScore;
  }

  setAffinity(fromId: string, toId: string, score: number): void {
    this.scores.set(this.key(fromId, toId), clamp(score));
  }

  getInteractionCount(fromId: string, toId: string): number {
    return this.interactions.get(this.key(fromId, toId)) ?? 0;
  }

  /**
   * 分析一次对话并更新好感度（对应原书 analyze_and_update_affinity）。
   * judgeId 听 speakerId 说了一句话并给出回复：judge 对 speaker 的好感
   * 基于 speaker 的话（以及 judge 自己的回复）发生变化。
   */
  async updateAffinity(
    judgeId: string,
    speakerId: string,
    speakerMessage: string,
    judgeReply: string,
  ): Promise<AffinityUpdateResult> {
    const oldScore = this.getAffinity(judgeId, speakerId);
    const result = await this.analyzer(speakerMessage, judgeReply);
    const newScore = clamp(oldScore + result.change);
    const key = this.key(judgeId, speakerId);
    this.scores.set(key, newScore);
    const interactionCount = (this.interactions.get(key) ?? 0) + 1;
    this.interactions.set(key, interactionCount);
    return {
      judgeId,
      speakerId,
      oldScore,
      newScore,
      change: newScore - oldScore,
      oldLevel: getAffinityLevel(oldScore),
      newLevel: getAffinityLevel(newScore),
      reason: result.reason,
      sentiment: result.sentiment,
      interactionCount,
    };
  }

  /** 构建注入对话提示词的好感度上下文（对应原书 chat() 里的 affinity_context） */
  buildAffinityContext(judgeId: string, speakerId: string): string {
    const score = this.getAffinity(judgeId, speakerId);
    const { level, tone } = getAffinityTone(score);
    return `你与${speakerId}的关系：${level}（好感度 ${Math.round(score)}/100）。对话风格：${tone}。`;
  }
}
