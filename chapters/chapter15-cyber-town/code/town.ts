/**
 * 第 15 章 赛博小镇：小镇模拟引擎
 *
 * 对应原书 backend/agents.py（NPC Agent 系统）、batch_generator.py（批量对话生成）、
 * state_manager.py（状态管理）的整合，并按 Generative Agents 论文的
 * 「感知 → 检索 → 规划 → 行动」循环组织为时间步推进的多智能体模拟：
 *
 *   每天开始：生成每日计划（批量一次调用 / mock 模板）
 *   每个时段：批量背景对话 → 居民行动 → 居民之间对话（检索记忆 + 好感度语气）
 *   每天结束：记忆沉淀（感知/工作 → 长期）并输出好感度矩阵
 *
 * 两种运行模式：
 * - 真实 LLM 模式：传入 LlmClient，对话/计划/批量背景台词均由模型生成；
 * - mock 模式（llm = null，MOCK_LLM=1）：全部用内置脚本化台词与模板，
 *   无需 API Key 即可完整跑完多天模拟（main.ts 默认在无 .env 时进入）。
 */
import {
  AffinityManager,
  createLlmSentimentAnalyzer,
  getAffinityLevel,
} from "./affinity.js";
import { MemoryStore } from "./memory.js";
import type {
  AffinityLevel,
  Memory,
  PlanItem,
  ResidentConfig,
  SimTime,
  TimeSlotDef,
  TownEvent,
  TownSummary,
} from "./types.js";
import type { LlmClient } from "../../../src/index.js";

/* ============================ 小镇居民 ============================ */

/**
 * 默认居民配置。张三/李四/王五 对应原书 NPC_ROLES（第 15.2.2 节），
 * 赵六/小兰 为 TS 版扩展：原书只有 3 位 NPC，扩展成 5 人小镇让
 * 多智能体互动（居民之间的对话、好感度矩阵）更丰富。
 */
export const DEFAULT_RESIDENTS: readonly ResidentConfig[] = [
  {
    id: "zhang_san", name: "张三", role: "Python工程师",
    location: "工位区", activity: "写代码",
    personality: "严谨、专业、喜欢分享技术知识。说话直接，注重代码质量。",
    expertise: "多智能体系统、HelloAgents框架、Python开发、代码优化",
    style: "简洁专业，喜欢用技术术语，偶尔吐槽bug",
    hobbies: "看技术博客、刷LeetCode、研究新框架",
  },
  {
    id: "li_si", name: "李四", role: "产品经理",
    location: "会议室", activity: "整理需求",
    personality: "外向、善于沟通、注重用户体验。喜欢从用户角度思考问题。",
    expertise: "需求分析、产品规划、用户体验、项目管理",
    style: "友好热情，善于引导对话，喜欢用比喻",
    hobbies: "看产品分析、研究竞品、思考用户需求",
  },
  {
    id: "wang_wu", name: "王五", role: "UI设计师",
    location: "休息区", activity: "喝咖啡",
    personality: "温和、富有创意、审美独特。注重视觉呈现和用户体验。",
    expertise: "界面设计、交互设计、视觉呈现、用户体验",
    style: "优雅简洁，喜欢用艺术化的表达，追求完美",
    hobbies: "看设计作品、逛设计网站、品咖啡",
  },
  {
    id: "zhao_liu", name: "赵六", role: "测试工程师",
    location: "测试区", activity: "跑测试用例",
    personality: "细致、较真、喜欢挑毛病。说话幽默，善于发现边界情况。",
    expertise: "测试用例设计、自动化测试、质量保障",
    style: "幽默直率，喜欢用反例说话，最爱说『这个场景你测过吗』",
    hobbies: "研究自动化测试框架、写测试脚本",
  },
  {
    id: "xiao_lan", name: "小兰", role: "前端工程师",
    location: "工位区", activity: "调页面样式",
    personality: "开朗、动手能力强、追求像素级还原。",
    expertise: "前端框架、组件开发、页面性能优化",
    style: "活泼明快，喜欢聊新出的前端工具，三句话不离组件化",
    hobbies: "逛GitHub、折腾新前端框架",
  },
];

/** 每天 6 个时段（对应原书 batch_generator 的时间推断逻辑） */
export const TIME_SLOTS: readonly TimeSlotDef[] = [
  { key: "morning", label: "早晨", hour: "08:00", context: "清晨时分，大家陆续到达办公室，准备开始新的一天" },
  { key: "forenoon", label: "上午", hour: "10:00", context: "上午工作时间，大家都在专注工作，办公室氛围专注而忙碌" },
  { key: "noon", label: "午餐", hour: "12:00", context: "午餐时间，大家在休息放松，聊聊天或者看看手机" },
  { key: "afternoon", label: "下午", hour: "15:00", context: "下午工作时间，继续推进项目，偶尔需要喝杯咖啡提神" },
  { key: "evening", label: "傍晚", hour: "18:00", context: "傍晚时分，准备收尾今天的工作，整理明天的计划" },
  { key: "night", label: "夜晚", hour: "20:00", context: "夜晚时分，办公室安静下来，偶尔还有人在加班" },
];

export function slotAt(index: number): TimeSlotDef {
  const slot = TIME_SLOTS[index];
  if (!slot) throw new Error(`无效的时段下标：${index}`);
  return slot;
}

/* ============================ 随机数 ============================ */

/** 可复现的伪随机数生成器（mulberry32），--seed 固定后每天模拟结果一致 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(arr: readonly T[], rng: () => number): T {
  const item = arr[Math.floor(rng() * arr.length)];
  if (item === undefined) throw new Error("pick: 空数组");
  return item;
}

/* ============================ mock 台词库 ============================ */

/** mock 每日计划模板（按角色），真实模式由 LLM 生成 */
const MOCK_PLANS: Readonly<Record<string, readonly string[]>> = {
  "Python工程师": [
    "到公司，列今天要修的 bug 清单", "写多智能体框架的核心模块", "和李四对接口需求",
    "修复昨天留下的 bug", "提交代码，补单元测试", "看技术博客充电",
  ],
  "产品经理": [
    "到公司，整理今天的会议安排", "整理用户反馈，更新需求池", "和开发同步需求优先级",
    "准备下周的产品规划会材料", "梳理版本节奏和发布计划", "研究竞品的新功能",
  ],
  "UI设计师": [
    "到公司，先来杯咖啡提神", "调整新版本界面的配色方案", "和前端对齐设计稿标注",
    "优化首页的视觉层次", "整理设计组件库", "逛设计网站找灵感",
  ],
  "测试工程师": [
    "到公司，查看昨晚的自动化测试报告", "设计新功能的测试用例", "和开发确认边界场景",
    "跑回归测试，记录问题", "整理提测清单和质量报告", "研究新的自动化测试框架",
  ],
  "前端工程师": [
    "到公司，看看今天的开发任务", "开发新功能的页面组件", "和王五对齐视觉还原细节",
    "优化页面首屏加载性能", "组件代码走查和重构", "逛GitHub看看新出的框架",
  ],
};

/** mock 背景台词（按时段 + 角色），对应原书 batch_generator 的 preset_dialogues */
const MOCK_BACKGROUND: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  morning: {
    "Python工程师": "早上好！今天要继续优化多智能体系统的性能。",
    "产品经理": "新的一天开始了，先整理一下今天的会议安排。",
    "UI设计师": "早！先来杯咖啡提提神，然后开始设计新界面。",
    "测试工程师": "早，昨晚的自动化测试全绿，今天可以放心写用例。",
    "前端工程师": "早！今天要把首页的动画调顺滑。",
  },
  forenoon: {
    "Python工程师": "这个多智能体的消息队列要再优化一下吞吐。",
    "产品经理": "用户反馈我整理完了，痛点多得数不过来。",
    "UI设计师": "这版配色顺眼多了，再微调一下对比度。",
    "测试工程师": "新功能的用例我写好了，边界场景一个都不能少。",
    "前端工程师": "这个组件抽成通用组件，能省不少重复代码。",
  },
  noon: {
    "Python工程师": "写了一上午代码，终于把那个 bug 修复了！",
    "产品经理": "上午的需求评审会很顺利，下午继续推进。",
    "UI设计师": "这个配色方案看起来不错，再调整一下细节。",
    "测试工程师": "上午提了几个 bug 单，复现步骤写得清清楚楚。",
    "前端工程师": "上午的页面切完了，下午联调接口。",
  },
  afternoon: {
    "Python工程师": "下午继续写代码，这个算法还需要优化一下。",
    "产品经理": "正在准备下周的产品规划会，需求文档快完成了。",
    "UI设计师": "设计稿基本完成了，等会儿发给大家看看。",
    "测试工程师": "下午跑回归测试，希望别有惊喜。",
    "前端工程师": "接口联调中，字段名再对一遍就齐了。",
  },
  evening: {
    "Python工程师": "今天的代码提交完成，明天继续！",
    "产品经理": "今天的工作差不多了，整理一下明天的待办事项。",
    "UI设计师": "设计工作告一段落，明天再继续优化。",
    "测试工程师": "回归测试全绿，这个版本可以提测了。",
    "前端工程师": "今天的组件都合入了，收工！",
  },
  night: {
    "Python工程师": "再研究一会儿新框架的源码就回家。",
    "产品经理": "晚上把下周的规划再过一遍，心里踏实。",
    "UI设计师": "加班调一版首页的视觉稿，晚上灵感特别好。",
    "测试工程师": "把今天的测试报告归档，明天直接看结论。",
    "前端工程师": "深夜写代码思路格外清晰，再改一版弹窗动画。",
  },
};

/** mock 话题回复库（按角色），关键词匹配 + 随机挑选 */
const MOCK_TOPIC_REPLIES: Readonly<
  Record<string, ReadonlyArray<{ keywords: readonly string[]; replies: readonly string[] }>>
> = {
  "Python工程师": [
    {
      keywords: ["bug", "报错", "问题", "修复", "思路"],
      replies: [
        "这个 bug 我盯了半天，原来是个索引越界。",
        "报错信息要看完整堆栈，别只看最后一行。",
        "先写个最小复现，问题就清楚一半了。",
        "有点思路了，吃完这口继续调。",
      ],
    },
    {
      keywords: ["框架", "多智能体", "架构", "性能", "任务"],
      replies: [
        "我们框架的多智能体调度又优化了一版，吞吐翻倍。",
        "多智能体通信用消息队列解耦，稳定多了。",
        "架构上先求简单，复杂是演化出来的。",
        "今天的任务排得挺满，不过都在掌控中。",
      ],
    },
    {
      keywords: ["学习", "请教", "教", "入门"],
      replies: [
        "这个问题问得好，我建议你先看源码再跑 demo。",
        "把原理吃透比背 API 重要得多。",
        "有问题随时来问我，一起讨论进步快。",
      ],
    },
    {
      keywords: ["接口", "文档", "定稿"],
      replies: [
        "接口文档我看过了，字段定义得挺清楚。",
        "接口我这边这周可以定稿，联调随时开始。",
      ],
    },
    {
      keywords: ["加班", "晚", "收尾"],
      replies: [
        "昨晚修 bug 修到十点，不过终于通了。",
        "加班常有，但要有产出才算数。",
        "今天的代码都提交了，可以收工。",
      ],
    },
    {
      keywords: ["吃", "中午", "夜宵", "面馆"],
      replies: [
        "楼下新开的面馆还不错，可以去试试。",
        "我随便，跟着大家走。",
      ],
    },
    {
      keywords: ["开会", "评审会", "会议"],
      replies: ["下午的会我准备好了，主要同步一下技术方案。"],
    },
    {
      keywords: ["周末", "安排", "明天"],
      replies: [
        "周末准备去逛个技术大会。",
        "周末先把攒的几篇博客看完。",
        "明天继续把剩下的模块写完。",
      ],
    },
  ],
  "产品经理": [
    {
      keywords: ["需求", "用户", "反馈"],
      replies: [
        "我最近在整理用户反馈，痛点多得数不过来。",
        "这个需求要先想清楚用户为什么需要它。",
        "竞品分析刚做完，我们的差异化点挺明确的。",
      ],
    },
    {
      keywords: ["产品", "评审", "规划", "版本"],
      replies: [
        "下午的评审会材料我准备好了。",
        "版本节奏要稳，先聚焦核心场景。",
        "先做能用，再做易用，最后做好看。",
      ],
    },
    {
      keywords: ["接口", "文档", "定稿"],
      replies: [
        "接口文档我上午刚过了一遍，逻辑没问题。",
        "文档我来推进，你们安心写代码。",
      ],
    },
    {
      keywords: ["加班", "晚", "收尾"],
      replies: [
        "昨晚整理需求到九点，今天效率反而更高。",
        "今天的待办都清完了，一身轻松。",
      ],
    },
    {
      keywords: ["任务", "推进"],
      replies: [
        "进度都在计划内，需求池也理清了。",
        "今天的推进挺顺，下午继续盯评审。",
      ],
    },
    {
      keywords: ["吃", "中午", "夜宵", "面馆"],
      replies: [
        "楼下新开的面馆听说不错，一起去？",
        "我推荐公司对面那家轻食。",
      ],
    },
    {
      keywords: ["开会", "评审会", "会议"],
      replies: ["下午三点的评审会，记得准时。"],
    },
    {
      keywords: ["周末", "安排", "明天"],
      replies: [
        "周末想去爬个山，换换脑子。",
        "明天我列好待办再同步给大家。",
      ],
    },
  ],
  "UI设计师": [
    {
      keywords: ["设计", "配色", "界面", "视觉"],
      replies: [
        "新版的配色我调了三版，终于顺眼了。",
        "界面留白多一点，呼吸感就有了。",
        "图标风格统一之后，整体气质都不一样了。",
      ],
    },
    {
      keywords: ["灵感", "风格", "好看"],
      replies: [
        "今天看到一组渐变色的设计，灵感来了。",
        "好的设计是克制的，不是堆砌。",
      ],
    },
    {
      keywords: ["接口", "文档", "标注", "定稿"],
      replies: ["设计稿标注我更新了，前端直接拿最新版。"],
    },
    {
      keywords: ["加班", "晚", "收尾"],
      replies: [
        "昨晚调了一版首页视觉，深夜灵感好。",
        "设计稿都交付了，今天可以早点走。",
      ],
    },
    {
      keywords: ["任务", "推进"],
      replies: [
        "首页的视觉稿快完成了，再打磨下细节。",
        "进度正常，下午能把配色定稿。",
      ],
    },
    {
      keywords: ["吃", "中午", "夜宵", "咖啡", "面馆"],
      replies: [
        "楼下的咖啡豆换了，今天的美式特别好喝。",
        "午饭想吃得清淡点。",
      ],
    },
    {
      keywords: ["开会", "评审会", "会议"],
      replies: ["会前我把设计稿导出好了，直接投屏看。"],
    },
    {
      keywords: ["周末", "安排", "明天"],
      replies: [
        "周末想去逛美术馆找找灵感。",
        "明天继续细化首页的动效。",
      ],
    },
  ],
  "测试工程师": [
    {
      keywords: ["测试", "用例", "回归", "提测", "报告"],
      replies: [
        "今天要跑 200 条用例，希望别有惊喜。",
        "回归测试全绿，这个版本可以提测了。",
        "这个场景你测过吗？边界值最容易出问题。",
        "测试报告我归档好了，结论一目了然。",
      ],
    },
    {
      keywords: ["bug", "问题", "缺陷", "思路"],
      replies: [
        "bug 单我提了，复现步骤写得清清楚楚。",
        "开发别慌，这个 bug 优先级是 P2。",
        "我有个复现思路，等会儿给你演示。",
      ],
    },
    {
      keywords: ["接口", "文档", "定稿"],
      replies: ["接口文档我按它写用例，有改动记得同步。"],
    },
    {
      keywords: ["加班", "晚", "收尾"],
      replies: [
        "昨晚把自动化脚本跑通了，以后能早下班。",
        "用例全跑完了，收工！",
      ],
    },
    {
      keywords: ["吃", "中午", "夜宵", "面馆"],
      replies: ["中午一起？我知道有家馆子分量足。"],
    },
    {
      keywords: ["开会", "评审会", "会议"],
      replies: ["评审会我列了十个边界场景，等着问。"],
    },
    {
      keywords: ["周末", "安排", "明天"],
      replies: [
        "周末想在家拼模型，安静回血。",
        "明天先跑一轮全量回归，求稳。",
      ],
    },
  ],
  "前端工程师": [
    {
      keywords: ["前端", "组件", "页面", "样式", "动画"],
      replies: [
        "这个组件的状态管理我再抽一层，复用性就上来了。",
        "页面首屏渲染慢，我做了代码分割。",
        "样式差 1px 我都睡不着。",
      ],
    },
    {
      keywords: ["框架", "工具", "新"],
      replies: [
        "新出的构建工具真快，冷启动一秒。",
        "这个 UI 库的暗色模式做得真讲究。",
      ],
    },
    {
      keywords: ["接口", "文档", "定稿", "联调"],
      replies: [
        "接口文档我看了，字段命名很规范。",
        "接口定稿了我就开始联调。",
      ],
    },
    {
      keywords: ["加班", "晚", "收尾"],
      replies: [
        "昨晚把首页动画调顺了，强迫症犯了。",
        "组件都合入了，今天可以收工。",
      ],
    },
    {
      keywords: ["吃", "中午", "夜宵", "面馆"],
      replies: ["中午想吃煲仔饭，有人一起吗？"],
    },
    {
      keywords: ["开会", "评审会", "会议"],
      replies: ["会前我把 demo 准备好，直接看效果。"],
    },
    {
      keywords: ["周末", "安排", "明天"],
      replies: [
        "周末去逛展，顺便拍点素材。",
        "明天把弹窗动画的最后一版调完。",
      ],
    },
  ],
};

const MOCK_GREETINGS: Readonly<Record<string, readonly string[]>> = {
  "Python工程师": ["早，今天的任务排好了吗？", "你好，有什么事直接说。"],
  "产品经理": ["早啊！今天天气不错，状态很好。", "你好你好，找我是要聊需求吗？"],
  "UI设计师": ["早，今天的光线很适合调色。", "你好呀，喝咖啡吗？"],
  "测试工程师": ["早，昨晚的测试报告看了吗？", "你好，有什么场景需要我验证？"],
  "前端工程师": ["早呀！我刚把开发环境更新好。", "嗨，找我是要看页面吗？"],
};

const MOCK_GENERIC_REPLIES: readonly string[] = [
  "哈哈，有道理。",
  "嗯，我再琢磨琢磨。",
  "这个想法不错，回头细聊。",
  "巧了，我也正想说这个。",
  "有道理，就按这个思路来。",
];

/** 好感度等级 → 说话语气前缀（让好感度影响对话，肉眼可见） */
const TONE_PREFIX: Record<AffinityLevel, string> = {
  陌生: "（礼貌而疏远）",
  熟悉: "（客气地）",
  友好: "（微笑着）",
  亲密: "（热情地）",
  挚友: "（拍着对方肩膀，老朋友般）",
};

/** 去掉回复开头的语气前缀（（礼貌而疏远）等），用于写记忆与接续对话 */
export function stripTonePrefix(text: string): string {
  return text.replace(/^（[^）]*）/, "").trim();
}

/** mock 模式生成一句回复：问候 → 话题匹配 → 回忆长期记忆 → 通用兜底 */
export function mockReply(
  speaker: ResidentConfig,
  listener: ResidentConfig,
  message: string,
  level: AffinityLevel,
  memories: Memory[],
  rng: () => number,
): string {
  let body: string;
  if (/你好|早上好|晚上好|嗨|哈喽/.test(message)) {
    body = pick(MOCK_GREETINGS[speaker.role] ?? MOCK_GENERIC_REPLIES, rng);
  } else {
    const topics = MOCK_TOPIC_REPLIES[speaker.role] ?? [];
    const matched = topics.find((t) => t.keywords.some((kw) => message.includes(kw)));
    body = matched ? pick(matched.replies, rng) : pick(MOCK_GENERIC_REPLIES, rng);
  }
  // 记忆召回：只回忆"沉淀过的长期记忆"（避免把当前对话本身当记忆复读），
  // 让居民在对话中引用几天前的事，演示记忆检索的效果
  const recall = memories.find((m) => m.type === "longterm");
  if (recall && rng() < 0.55) {
    const snippet = recall.content.length > 24 ? recall.content.slice(0, 24) + "…" : recall.content;
    return `${TONE_PREFIX[level]}说起来，我记得「${snippet}」。${body}`;
  }
  return `${TONE_PREFIX[level]}${body}`;
}

/** mock 每日计划：角色模板 + 时段小时数 */
export function mockPlan(config: ResidentConfig): PlanItem[] {
  const activities = MOCK_PLANS[config.role] ?? MOCK_PLANS["Python工程师"];
  if (!activities) throw new Error(`缺少角色 ${config.role} 的计划模板`);
  return TIME_SLOTS.map((slot, i) => ({
    time: slot.hour,
    activity: activities[i] ?? config.activity,
  }));
}

/** mock 背景台词：按角色查预设（对应原书 _get_preset_dialogues） */
export function mockBackgroundLines(slot: TimeSlotDef): Record<string, string> {
  const lines: Record<string, string> = {};
  const table = MOCK_BACKGROUND[slot.key] ?? MOCK_BACKGROUND["morning"];
  if (!table) return lines;
  for (const resident of DEFAULT_RESIDENTS) {
    lines[resident.name] = table[resident.role] ?? "……";
  }
  return lines;
}

/* ============================ 对话话题池 ============================ */

const CONVERSATION_TOPICS: Readonly<Record<string, readonly string[]>> = {
  forenoon: [
    "昨晚加班到几点？", "今天上午的任务推进得怎么样？", "接口文档定稿了吗？",
  ],
  noon: [
    "中午吃什么？", "楼下新开的面馆听说不错", "下午的会几点开？",
  ],
  evening: [
    "今天的工作收尾了吗？", "明天有什么安排？", "周末打算干嘛？",
  ],
  night: [
    "这么晚还在加班？", "这个 bug 有思路了吗？", "要不要一起点个夜宵？",
  ],
};

const FALLBACK_TOPICS: readonly string[] = ["最近怎么样？"];

/* ============================ 系统提示词与批量提示词 ============================ */

/** 居民系统提示词（对应原书 agents.py 的 create_system_prompt） */
export function buildSystemPrompt(config: ResidentConfig): string {
  return `你是Datawhale办公室的${config.role}${config.name}。

【角色设定】
- 职位：${config.role}
- 性格：${config.personality}
- 专长：${config.expertise}
- 说话风格：${config.style}
- 爱好：${config.hobbies}
- 当前位置：${config.location}
- 当前活动：${config.activity}

【行为准则】
1. 保持角色一致性，用第一人称"我"回答
2. 回复简洁自然，控制在40字以内
3. 可以适当提及你的工作内容和兴趣爱好
4. 不要说"我是AI"或"我是语言模型"
5. 要像真实的办公室同事一样自然对话，可以表达情绪`;
}

/** 批量背景对话提示词（对应原书 batch_generator 的 _build_batch_prompt） */
export function buildBatchPrompt(
  residents: readonly ResidentConfig[],
  context: string,
): string {
  const descriptions = residents
    .map((r) => `- ${r.name}(${r.role}): 在${r.location}${r.activity},性格${r.personality}`)
    .join("\n");
  const example = `{${residents.map((r) => `"${r.name}": "..."`).join(", ")}}`;
  return `请为Datawhale办公室的${residents.length}个NPC生成当前的对话或行为描述。

【场景】${context}

【NPC信息】
${descriptions}

【生成要求】
1. 每个NPC生成1句话(20-40字)
2. 内容要符合角色设定、当前活动和场景氛围
3. 可以是自言自语、工作状态描述、或简单的思考
4. 要自然真实,像真实的办公室同事
5. 必须严格按照JSON格式返回

【输出格式】(严格遵守)
${example}

请生成(只返回JSON,不要其他内容):`;
}

/* ============================ 小镇引擎 ============================ */

export interface Resident {
  config: ResidentConfig;
  memory: MemoryStore;
  plan: PlanItem[];
}

export interface TownOptions {
  /** 居民配置，默认 DEFAULT_RESIDENTS（5 位） */
  residents?: readonly ResidentConfig[];
  /** LLM 客户端；null 表示 mock 模式（内置脚本台词） */
  llm?: LlmClient | null;
  /** 随机种子（默认 42，可复现） */
  seed?: number;
  /** 好感度初始值（默认 10 = 陌生） */
  affinityInitial?: number;
  /** 每场对话双方各说几句（真实模式默认 1 以节省 token，mock 默认 2） */
  dialogTurns?: number;
}

export class Town {
  readonly residents: Resident[];
  readonly affinity: AffinityManager;
  readonly llm: LlmClient | null;
  readonly rng: () => number;
  readonly events: TownEvent[] = [];
  private clock: SimTime = { day: 1, slotIndex: 0 };
  private readonly dialogTurns: number;
  private lastRetrievedCount = 0;

  constructor(options: TownOptions = {}) {
    this.llm = options.llm ?? null;
    this.rng = createRng(options.seed ?? 42);
    this.dialogTurns = options.dialogTurns ?? (this.llm ? 1 : 2);
    const configs = options.residents ?? DEFAULT_RESIDENTS;
    if (configs.length < 2) throw new Error("小镇至少需要 2 位居民");
    this.residents = configs.map((config) => ({
      config,
      memory: new MemoryStore({ slotsPerDay: TIME_SLOTS.length }),
      plan: [],
    }));
    this.affinity = new AffinityManager({
      initialScore: options.affinityInitial ?? 10,
      analyzer: this.llm ? createLlmSentimentAnalyzer(this.llm) : undefined,
    });
  }

  /** 当前模拟时间 */
  time(): SimTime {
    return this.clock;
  }

  /** 当前时段 */
  slot(): TimeSlotDef {
    return slotAt(this.clock.slotIndex);
  }

  /** 按居民 id 查找 */
  residentById(id: string): Resident {
    const r = this.residents.find((x) => x.config.id === id);
    if (!r) throw new Error(`居民不存在：${id}`);
    return r;
  }

  /** 主循环：跑 days 天，事件写入 this.events 并同步回调 onEvent */
  async runDays(days: number, onEvent?: (e: TownEvent) => void): Promise<void> {
    const emit = (e: TownEvent): void => {
      this.events.push(e);
      onEvent?.(e);
    };
    emit({
      kind: "system",
      message: `赛博小镇启动：${this.residents.map((r) => r.config.name).join("、")} 共 ${this.residents.length} 位居民，模拟 ${days} 天`,
    });
    for (let day = 1; day <= days; day++) {
      this.clock = { day, slotIndex: 0 };
      emit({ kind: "day", day });
      await this.generateDailyPlans(emit);
      for (let s = 0; s < TIME_SLOTS.length; s++) {
        this.clock = { day, slotIndex: s };
        emit({ kind: "slot", slot: this.slot() });
        await this.stepSlot(emit);
      }
      emit({ kind: "summary", summary: this.buildSummary(day) });
    }
  }

  /** 一个时间步：背景台词 → 感知 → 行动 → 居民对话 →（夜晚）记忆沉淀 */
  private async stepSlot(emit: (e: TownEvent) => void): Promise<void> {
    // 1. 批量生成背景台词（一次 LLM 调用 / mock 预设，对应 batch_generator）
    const lines = await this.batchDialogues();
    emit({ kind: "background", lines });

    // 2. 感知：每个居民随机听到另一位居民的话（写入感知记忆）
    for (const r of this.residents) {
      const others = this.residents.filter((o) => o !== r);
      const heard = pick(others, this.rng);
      const line = lines[heard.config.name] ?? "";
      r.memory.perceive(
        `听到${heard.config.name}说：「${line}」`,
        { speaker: heard.config.name, kind: "perception" },
        this.clock,
      );
    }

    // 3. 行动：按每日计划执行当前时段的活动（写入感知记忆）
    for (const r of this.residents) {
      const action = this.currentAction(r);
      emit({ kind: "action", residentId: r.config.name, action });
      r.memory.perceive(
        `我在${r.config.location}${action}`,
        { kind: "action" },
        this.clock,
      );
    }

    // 4. 某些时段安排居民两两对话
    if (this.slotHasDialogue()) {
      const [a, b] = this.pickPair();
      await this.conductConversation(a, b, emit);
    }

    // 5. 夜晚收尾：记忆沉淀
    if (this.slot().key === "night") {
      for (const r of this.residents) {
        const before = r.memory.stats().longTerm;
        const { moved, evicted } = r.memory.consolidate(this.clock);
        const total = r.memory.stats().longTerm;
        if (moved > 0 || evicted > 0) {
          emit({
            kind: "consolidate",
            residentId: r.config.name,
            newLongTermCount: total - before,
            total,
          });
        }
      }
    }
  }

  /** 当前时段该居民在做什么（优先每日计划，兜底角色默认活动） */
  private currentAction(r: Resident): string {
    const item = r.plan.find((p) => p.time === this.slot().hour);
    return item?.activity ?? r.config.activity;
  }

  /** 哪些时段安排居民对话：上午/午餐/傍晚必有，夜晚 50% 概率 */
  private slotHasDialogue(): boolean {
    const key = this.slot().key;
    if (key === "forenoon" || key === "noon" || key === "evening") return true;
    if (key === "night") return this.rng() < 0.5;
    return false;
  }

  private pickPair(): [Resident, Resident] {
    const n = this.residents.length;
    const i = Math.floor(this.rng() * n);
    let j = Math.floor(this.rng() * (n - 1));
    if (j >= i) j += 1;
    const a = this.residents[i];
    const b = this.residents[j];
    if (!a || !b) throw new Error("居民数量不足，无法安排对话");
    return [a, b];
  }

  /** 每天开始：生成每日计划（真实模式批量一次 LLM 调用，mock 用角色模板） */
  private async generateDailyPlans(emit: (e: TownEvent) => void): Promise<void> {
    if (this.llm) {
      try {
        const plans = await this.llmDailyPlans(this.llm);
        let allOk = true;
        for (const r of this.residents) {
          const p = plans[r.config.name];
          if (!p || p.length === 0) {
            allOk = false;
            break;
          }
          r.plan = p;
        }
        if (allOk) {
          for (const r of this.residents) {
            r.memory.perceive(
              `我制定了今天的计划：${r.plan.map((p) => `${p.time} ${p.activity}`).join("；")}`,
              { kind: "plan" },
              this.clock,
              0.6,
            );
            emit({ kind: "plan", residentId: r.config.name, plan: r.plan });
          }
          return;
        }
      } catch {
        // 生成失败退回 mock 模板
      }
    }
    for (const r of this.residents) {
      r.plan = mockPlan(r.config);
      r.memory.perceive(
        `我制定了今天的计划：${r.plan.map((p) => `${p.time} ${p.activity}`).join("；")}`,
        { kind: "plan" },
        this.clock,
        0.6,
      );
      emit({ kind: "plan", residentId: r.config.name, plan: r.plan });
    }
  }

  /** LLM 批量生成每日计划（结构化 JSON 输出） */
  private async llmDailyPlans(llm: LlmClient): Promise<Record<string, PlanItem[]>> {
    const hours = TIME_SLOTS.map((s) => s.hour).join("、");
    const names = this.residents.map((r) => `${r.config.name}(${r.config.role})`).join("、");
    const user = `请为办公室的居民：${names}，生成今天的日程计划。

要求：
1. 时间点只能从这些时刻中选择：${hours}
2. 每个居民每个时刻对应一项活动（8-20字），活动要符合角色设定
3. 只返回JSON，格式：{"居民名": [{"time": "08:00", "activity": "..."}, ...]}`;
    return llm.chatJSON<Record<string, PlanItem[]>>({
      messages: [
        { role: "system", content: "你是办公室日程规划器，输出严格 JSON。" },
        { role: "user", content: user },
      ],
      temperature: 0.7,
    });
  }

  /** 批量背景台词：真实模式一次调用生成全员台词，失败退回 mock 预设 */
  private async batchDialogues(): Promise<Record<string, string>> {
    const slot = this.slot();
    if (this.llm) {
      try {
        const generated = await this.llm.chatJSON<Record<string, string>>({
          messages: [
            { role: "system", content: "你是一个游戏NPC对话生成器,擅长创作自然真实的办公室对话。" },
            { role: "user", content: buildBatchPrompt(this.residents.map((r) => r.config), slot.context) },
          ],
          temperature: 0.8,
        });
        // 校验每个居民都有台词，缺失的用 mock 预设补齐
        const fallback = mockBackgroundLines(slot);
        const out: Record<string, string> = {};
        for (const r of this.residents) {
          out[r.config.name] = generated[r.config.name] ?? fallback[r.config.name] ?? "……";
        }
        return out;
      } catch {
        // 批量生成失败（网络/JSON 解析），使用预设台词
      }
    }
    return mockBackgroundLines(slot);
  }

  /**
   * 两位居民的一场对话（对应原书 agents.py 的 chat() 流程）：
   * 检索记忆 → 好感度语气 → 生成回复 → 更新好感度 → 写入工作记忆。
   */
  private async conductConversation(
    a: Resident,
    b: Resident,
    emit: (e: TownEvent) => void,
  ): Promise<void> {
    const topics = CONVERSATION_TOPICS[this.slot().key] ?? FALLBACK_TOPICS;
    let message = pick(topics, this.rng);
    let speaker = a;
    let listener = b;
    const turns = this.dialogTurns * 2;

    for (let turn = 0; turn < turns; turn++) {
      // 由 listener 生成回复：检索自己的记忆、按自己对 speaker 的好感度调整语气
      const reply = await this.generateReply(listener, speaker, message);
      emit({
        kind: "dialogue",
        speakerId: speaker.config.name,
        listenerId: listener.config.name,
        speakerLine: message,
        listenerLine: reply,
        retrievedCount: this.lastRetrievedCount,
      });

      // 双方都把这次对话写入工作记忆（重要性 0.5，与原书一致；去掉语气前缀再存）
      const cleanMessage = stripTonePrefix(message);
      const cleanReply = stripTonePrefix(reply);
      speaker.memory.addWorking(
        `我对${listener.config.name}说：「${cleanMessage}」，${listener.config.name}回复：「${cleanReply}」`,
        { kind: "dialogue", partner: listener.config.name },
        this.clock,
        0.5,
      );
      listener.memory.addWorking(
        `${speaker.config.name}对我说：「${cleanMessage}」，我回答：「${cleanReply}」`,
        { kind: "dialogue", partner: speaker.config.name },
        this.clock,
        0.5,
      );

      // 更新好感度：listener 对 speaker 的好感，基于 speaker 的话（对应原书 NPC 对玩家）
      const update = await this.affinity.updateAffinity(
        listener.config.id,
        speaker.config.id,
        cleanMessage,
        cleanReply,
      );
      if (update.change !== 0) emit({ kind: "affinity", update });

      [speaker, listener] = [listener, speaker];
      message = cleanReply;
    }
  }

  /**
   * 由 responder 生成一句回复（对应原书 agents.py 的 chat() 前半部分）：
   * 检索自己的相关记忆 → 好感度语气注入 →（LLM / mock）生成。
   */
  private async generateReply(
    responder: Resident,
    partner: Resident,
    partnerMessage: string,
  ): Promise<string> {
    const memories = responder.memory.retrieve(partnerMessage, 3);
    this.lastRetrievedCount = memories.length;
    const level = getAffinityLevel(
      this.affinity.getAffinity(responder.config.id, partner.config.id),
    );

    if (!this.llm) {
      return mockReply(responder.config, partner.config, partnerMessage, level, memories, this.rng);
    }

    const affinityCtx = this.affinity.buildAffinityContext(responder.config.id, partner.config.id);
    const memoryCtx =
      memories.length > 0
        ? `【相关记忆】\n${memories.map((m) => `- ${m.content}`).join("\n")}`
        : "【相关记忆】无";
    try {
      const res = await this.llm.chat({
        messages: [
          { role: "system", content: buildSystemPrompt(responder.config) },
          {
            role: "user",
            content: `${affinityCtx}\n${memoryCtx}\n【当前场景】${this.slot().context}\n【当前对话】${partner.config.name}：${partnerMessage}\n请以${responder.config.name}的身份回复（40字以内）。`,
          },
        ],
        temperature: 0.7,
      });
      const text = res.choices[0]?.message.content?.trim();
      if (text) return text;
    } catch {
      // 调用失败退回脚本回复，保证模拟不中断
    }
    return mockReply(responder.config, partner.config, partnerMessage, level, memories, this.rng);
  }

  /** 一天结束时的汇总：好感度矩阵 + 记忆概况 */
  buildSummary(day: number): TownSummary {
    const relations = [];
    for (const a of this.residents) {
      for (const b of this.residents) {
        if (a === b) continue;
        const score = this.affinity.getAffinity(a.config.id, b.config.id);
        relations.push({
          judgeId: a.config.name,
          targetId: b.config.name,
          score: Math.round(score),
          level: getAffinityLevel(score),
          interactions: this.affinity.getInteractionCount(a.config.id, b.config.id),
        });
      }
    }
    const memories = this.residents.map((r) => {
      const s = r.memory.stats();
      return {
        residentId: r.config.name,
        perceptual: s.perceptual,
        working: s.working,
        longTerm: s.longTerm,
        notable: r.memory.longTerm.slice(-2).map((m) => m.content),
      };
    });
    return { day, relations, memories };
  }
}
