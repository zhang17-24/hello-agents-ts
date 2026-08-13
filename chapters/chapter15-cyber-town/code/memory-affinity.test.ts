/**
 * 第 15 章 赛博小镇：记忆系统与好感度系统测试（纯逻辑）
 *
 * 运行：npx vitest run chapters/chapter15-cyber-town
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  MemoryStore,
  tokenize,
  textToVector,
  cosineSimilarity,
  keywordOverlap,
  estimateImportance,
  memoryScore,
  stepsBetween,
} from "./memory.js";
import {
  AffinityManager,
  ruleBasedSentiment,
  getAffinityLevel,
  getAffinityTone,
  createLlmSentimentAnalyzer,
} from "./affinity.js";
import { LlmClient } from "../../../src/index.js";
import type { SimTime } from "./types.js";

const t = (day: number, slotIndex: number): SimTime => ({ day, slotIndex });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("分词与向量相似度（零依赖向量检索）", () => {
  it("tokenize：拉丁词与中文二元组", () => {
    const tokens = tokenize("Python 框架");
    expect(tokens).toContain("python");
    expect(tokens).toContain("框架");
    // 停用词被过滤
    expect(tokenize("我的是")).not.toContain("我的");
  });

  it("cosineSimilarity：相同文本为 1，无关文本接近 0", () => {
    const a = textToVector("我在研究多智能体框架");
    expect(cosineSimilarity(a, textToVector("我在研究多智能体框架"))).toBeCloseTo(1, 5);
    expect(cosineSimilarity(a, textToVector("今天中午吃了麻辣烫"))).toBeLessThan(0.2);
  });

  it("keywordOverlap：查询词命中比例", () => {
    expect(keywordOverlap("Python 框架", "我在用 Python 写框架代码")).toBe(1);
    expect(keywordOverlap("Python 框架", "我喜欢喝咖啡")).toBe(0);
  });

  it("estimateImportance：重要关键词提高重要性", () => {
    expect(estimateImportance("我决定明天和李四讨论接口方案")).toBeGreaterThan(
      estimateImportance("今天天气不错"),
    );
  });

  it("stepsBetween：跨天时间步计算", () => {
    expect(stepsBetween(t(1, 1), t(1, 0), 6)).toBe(1);
    expect(stepsBetween(t(2, 0), t(1, 5), 6)).toBe(1);
    expect(stepsBetween(t(2, 0), t(1, 0), 6)).toBe(6);
  });
});

describe("MemoryStore：三层记忆架构", () => {
  it("感知记忆 → 沉淀 → 长期记忆（重要性阈值）", () => {
    const store = new MemoryStore({ importanceThreshold: 0.4 });
    store.perceive("我在工位区写代码", {}, t(1, 0));
    store.perceive("我决定明天和李四讨论接口方案", {}, t(1, 1)); // 含"决定/明天"，重要性高
    const result = store.consolidate(t(1, 5));

    expect(result.moved).toBe(1);
    expect(store.stats().longTerm).toBe(1);
    expect(store.longTerm[0]?.content).toContain("决定明天");
    expect(store.stats().perceptual).toBe(1); // 不重要的观察仍留在感知记忆
  });

  it("工作记忆：容量满时最旧的被挤出", () => {
    const store = new MemoryStore({ workingCapacity: 3 });
    for (let i = 0; i < 5; i++) {
      store.addWorking(`对话${i}`, {}, t(1, 0), 0.5);
    }
    expect(store.stats().working).toBe(3);
    expect(store.working[0]?.content).toBe("对话2");
  });

  it("工作记忆：TTL 过期清理，重要记忆沉淀", () => {
    const store = new MemoryStore({ workingTtlSteps: 2, importanceThreshold: 0.4 });
    store.addWorking("普通闲聊", {}, t(1, 0), 0.2);
    store.addWorking("我答应帮他重构模块", {}, t(1, 0), 0.7); // 重要
    const result = store.consolidate(t(1, 3)); // 3 步后，两条都过期

    expect(store.stats().working).toBe(0);
    expect(result.moved).toBe(1);
    expect(result.forgotten).toBe(1);
    expect(store.longTerm[0]?.content).toContain("重构模块");
  });

  it("长期记忆：超容量淘汰最旧且最不重要的", () => {
    const store = new MemoryStore({ longTermCapacity: 3, importanceThreshold: 0.1 });
    for (let i = 0; i < 5; i++) {
      store.addLongTerm(`重要记忆${i}`, {}, t(1, i), 0.9);
    }
    expect(store.stats().longTerm).toBe(3);
    // 最早写入的"重要记忆0"被淘汰
    expect(store.longTerm.some((m) => m.content === "重要记忆0")).toBe(false);
  });

  it("检索 topK：关键词/向量相似度优先返回相关记忆", () => {
    const store = new MemoryStore({ slotsPerDay: 6 });
    store.addLongTerm("我在研究多智能体框架的调度算法", {}, t(1, 0), 0.5);
    store.addLongTerm("今天中午和李四吃了麻辣烫", {}, t(1, 1), 0.5);
    store.addLongTerm("王五的新配色方案很好看", {}, t(1, 2), 0.5);

    const tech = store.retrieve("Python 框架 多智能体", 1, { now: t(1, 3) });
    expect(tech[0]?.content).toContain("多智能体框架");

    const lunch = store.retrieve("中午吃什么", 1, { now: t(1, 3) });
    expect(lunch[0]?.content).toContain("麻辣烫");
  });

  it("检索评分：重要性可压过时间新近度", () => {
    const store = new MemoryStore({ slotsPerDay: 6 });
    store.addLongTerm("明天要发布新版本，必须提前准备", {}, t(1, 0), 0.9); // 旧但重要
    store.addLongTerm("明天要发布新版本", {}, t(1, 5), 0.4); // 新但不重要

    const top = store.retrieve("新版本 发布", 1, { now: t(2, 0) });
    expect(top[0]?.importance).toBe(0.9);
  });

  it("memoryScore：更新且重要的记忆得分更高", () => {
    const old = { id: 1, type: "longterm" as const, content: "x", importance: 0.5, time: t(1, 0), meta: {} };
    const fresh = { id: 2, type: "longterm" as const, content: "x", importance: 0.5, time: t(1, 5), meta: {} };
    expect(memoryScore(fresh, "x", t(2, 0))).toBeGreaterThan(memoryScore(old, "x", t(2, 0)));
  });
});

describe("好感度系统", () => {
  it("规则情感分析：友好/不友好/中性", () => {
    const good = ruleBasedSentiment("谢谢你，帮了大忙！", "不客气");
    expect(good.change).toBeGreaterThan(0);
    expect(good.sentiment).toBe("positive");

    const bad = ruleBasedSentiment("你这个设计太蠢了", "抱歉，我会改进的");
    expect(bad.change).toBeLessThan(0);
    expect(bad.sentiment).toBe("negative");

    const neutral = ruleBasedSentiment("今天天气不错", "是啊");
    expect(neutral.change).toBe(0);
    expect(neutral.sentiment).toBe("neutral");
  });

  it("五级好感度与语气修饰", () => {
    expect(getAffinityLevel(10)).toBe("陌生");
    expect(getAffinityLevel(30)).toBe("熟悉");
    expect(getAffinityLevel(50)).toBe("友好");
    expect(getAffinityLevel(75)).toBe("亲密");
    expect(getAffinityLevel(90)).toBe("挚友");
    expect(getAffinityTone(90).tone).toContain("老朋友");
  });

  it("更新好感度：提升、等级变化与互动计数", async () => {
    const manager = new AffinityManager({ initialScore: 10 });
    const r1 = await manager.updateAffinity("李四", "张三", "谢谢你帮我调代码！", "不客气");
    expect(r1.newScore).toBe(15);
    expect(r1.newLevel).toBe("陌生");
    expect(r1.interactionCount).toBe(1);

    // 连续友好交流，跨过"陌生"进入"熟悉"
    let result = r1;
    for (let i = 0; i < 3; i++) {
      result = await manager.updateAffinity("李四", "张三", "你好，一起讨论下方案吧", "好的");
    }
    expect(result.newScore).toBeGreaterThan(20);
    expect(result.newLevel).toBe("熟悉");
    expect(result.interactionCount).toBe(4);
  });

  it("好感度有上下限（0-100）", async () => {
    const manager = new AffinityManager({ initialScore: 95 });
    const up = await manager.updateAffinity("王五", "张三", "你太厉害了！", "谢谢");
    expect(up.newScore).toBeLessThanOrEqual(100);

    manager.setAffinity("王五", "张三", 3);
    const down = await manager.updateAffinity("王五", "张三", "你就是个废物", "……");
    expect(down.newScore).toBe(0);
  });

  it("好感度按方向与对象隔离", async () => {
    const manager = new AffinityManager({ initialScore: 10 });
    await manager.updateAffinity("李四", "张三", "谢谢你！", "不客气");
    expect(manager.getAffinity("李四", "张三")).toBeGreaterThan(10);
    // 反向与第三方不受影响
    expect(manager.getAffinity("张三", "李四")).toBe(10);
    expect(manager.getAffinity("王五", "张三")).toBe(10);
  });

  it("LLM 版情感分析器：解析 JSON 并夹取范围（mock fetch）", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: '{"should_change": true, "change_amount": 12, "reason": "赞美工作", "sentiment": "positive"}',
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const llm = new LlmClient({
      baseUrl: "https://api.example.com/v1",
      apiKey: "test-key",
      model: "test-model",
      maxRetries: 0,
    });
    const analyzer = createLlmSentimentAnalyzer(llm);
    const result = await analyzer("你的代码写得真棒！", "谢谢！");

    expect(result.change).toBe(8); // 12 被夹取到上限 8
    expect(result.sentiment).toBe("positive");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("LLM 版情感分析器：失败退回规则版", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const llm = new LlmClient({
      baseUrl: "https://api.example.com/v1",
      apiKey: "test-key",
      model: "test-model",
      maxRetries: 0,
    });
    const analyzer = createLlmSentimentAnalyzer(llm);
    const result = await analyzer("你这个方案太蠢了", "抱歉");

    expect(result.change).toBeLessThan(0);
    expect(result.sentiment).toBe("negative");
  });
});
