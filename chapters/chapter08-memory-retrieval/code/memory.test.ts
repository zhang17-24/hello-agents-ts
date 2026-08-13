/**
 * 第 8 章测试：工作记忆淘汰、向量检索、分块、记忆整合（vitest）
 *
 * 覆盖本章的纯逻辑部分，无需 API key：
 *   - 文本工具（分词 / Token 估算）
 *   - 向量检索（余弦相似度 / 哈希嵌入 / topK）
 *   - 工作记忆（容量淘汰 / TTL / 混合检索排序 / 遗忘策略）
 *   - RAG 切分（标题感知段落 + Token 分块 + 重叠）
 *   - 记忆整合（重要性过滤 / 去重 / 合并 / 检索）
 *
 * 运行：npx vitest run chapters/chapter08-memory-retrieval
 */
import { describe, expect, it } from "vitest";
import { approxTokenLen, isCjk, tokenize } from "./text-utils.js";
import {
  LocalHashEmbedder,
  VectorIndex,
  cosineSimilarity,
  l2Normalize,
} from "./vector-search.js";
import { WorkingMemory } from "./working-memory.js";
import { chunkParagraphs, splitMarkdownByHeadings } from "./rag-pipeline.js";
import { FakeFactExtractor, LongTermMemoryStore, consolidateFacts } from "./memory-consolidation.js";

describe("文本工具", () => {
  it("tokenize：英文单词小写 + 中文二元组", () => {
    expect(tokenize("Python编程")).toEqual(["python", "编程"]);
    expect(tokenize("机器学习")).toEqual(["机器", "器学", "学习"]);
    expect(tokenize("")).toEqual([]);
  });

  it("approxTokenLen：CJK 每字 1 token，其余按空白分词计数", () => {
    // 注：与原书算法一致——无空格的纯 CJK 文本整体算作 1 个「词」，因此是 4+1
    expect(approxTokenLen("你好世界")).toBe(5);
    expect(approxTokenLen("hello world")).toBe(2);
    expect(approxTokenLen("你好 world")).toBe(4); // 2 个 CJK 字 + 2 个词
  });

  it("isCjk：识别汉字，拒绝字母", () => {
    expect(isCjk("汉")).toBe(true);
    expect(isCjk("a")).toBe(false);
  });
});

describe("向量检索", () => {
  it("cosineSimilarity：相同为 1，正交为 0，维度不一致抛错", () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
    expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow("维度不一致");
  });

  it("l2Normalize：归一化后模长为 1", () => {
    const v = l2Normalize(new Float64Array([3, 4]));
    expect(Math.hypot(v[0]!, v[1]!)).toBeCloseTo(1, 10);
  });

  it("LocalHashEmbedder：语义相近 > 无关文本", () => {
    const embedder = new LocalHashEmbedder(256);
    const a = embedder.embedSync("机器学习是人工智能的重要分支");
    const b = embedder.embedSync("机器学习包括监督学习和无监督学习");
    const c = embedder.embedSync("今天天气晴朗适合爬山");
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 10);
    expect(cosineSimilarity(a, b)).toBeGreaterThan(cosineSimilarity(a, c));
  });

  it("VectorIndex：topK 返回最相关文档", async () => {
    const index = new VectorIndex(new LocalHashEmbedder(256));
    await index.add("py", "Python是一种高级编程语言，语法简洁");
    await index.add("ml", "机器学习是人工智能的重要分支");
    await index.add("rag", "RAG是检索增强生成技术");
    const hits = await index.search("Python 编程", 2);
    expect(hits.length).toBe(2);
    expect(hits[0]!.id).toBe("py");
    expect(hits[0]!.score).toBeGreaterThan(0);
  });
});

describe("工作记忆", () => {
  it("容量淘汰：超出容量时淘汰重要性最低的记忆", () => {
    const wm = new WorkingMemory({ maxCapacity: 3 });
    wm.add("重要 A", 0.9);
    wm.add("琐碎 B", 0.2);
    wm.add("一般 C", 0.5);
    wm.add("新来的 D", 0.4); // 触发淘汰
    expect(wm.size()).toBe(3);
    expect(wm.all().some((m) => m.content === "琐碎 B")).toBe(false);
    expect(wm.all().some((m) => m.content === "新来的 D")).toBe(true);
  });

  it("同重要性时淘汰最旧的（时间戳回拨模拟）", () => {
    let clock = 1_000_000;
    const wm = new WorkingMemory({ maxCapacity: 2, now: () => clock });
    wm.add("旧记忆", 0.5);
    clock += 60_000;
    wm.add("新记忆", 0.5);
    wm.add("触发淘汰", 0.5);
    expect(wm.all().some((m) => m.content === "旧记忆")).toBe(false);
    expect(wm.all().some((m) => m.content === "新记忆")).toBe(true);
  });

  it("TTL：过期记忆被自动清理", () => {
    let clock = 1_000_000;
    const wm = new WorkingMemory({ ttlMs: 60_000, now: () => clock });
    wm.add("刚写入", 0.5);
    clock += 61_000;
    expect(wm.expire()).toBe(1);
    expect(wm.size()).toBe(0);
  });

  it("混合检索：相关记忆排在无关记忆前面", () => {
    const wm = new WorkingMemory();
    wm.add("Python是一种高级编程语言，语法简洁清晰", 0.8);
    wm.add("机器学习是人工智能的重要分支", 0.9);
    wm.add("数据结构包括数组和链表", 0.7);
    const results = wm.retrieve("Python编程", 3);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.item.content).toContain("Python");
  });

  it("时间衰减：内容相关度相同时较新的记忆排前面", () => {
    let clock = 10_000_000;
    const wm = new WorkingMemory({ ttlMs: 7 * 24 * 60 * 60_000, now: () => clock });
    wm.add("学习Transformer架构的基本原理", 0.7);
    clock -= 48 * 60 * 60_000;
    wm.add("学习注意力机制的原理", 0.7);
    clock += 48 * 60 * 60_000;
    const results = wm.retrieve("学习 Transformer 原理", 2);
    expect(results.length).toBe(2);
    expect(results[0]!.item.content).toContain("Transformer");
    expect(results[0]!.timeDecay).toBeGreaterThan(results[1]!.timeDecay);
  });

  it("遗忘策略：importance_based / time_based / capacity_based", () => {
    let clock = 5_000_000;
    const wm = new WorkingMemory({ maxCapacity: 10, now: () => clock });
    wm.add("高价值", 0.9);
    wm.add("低价值", 0.1);
    expect(wm.forget("importance_based", { threshold: 0.3 })).toBe(1);
    expect(wm.all().every((m) => m.importance >= 0.3)).toBe(true);

    const wm2 = new WorkingMemory({ maxCapacity: 10, now: () => clock });
    wm2.add("旧记忆", 0.9);
    clock += 40 * 60_000;
    wm2.add("新记忆", 0.9);
    expect(wm2.forget("time_based", { maxAgeMinutes: 30 })).toBe(1);
    expect(wm2.all().some((m) => m.content === "新记忆")).toBe(true);

    const wm3 = new WorkingMemory({ maxCapacity: 10 });
    for (let i = 0; i < 5; i++) wm3.add(`记忆${i}`, 0.1 + i * 0.1);
    expect(wm3.forget("capacity_based", { limit: 3 })).toBe(2);
    expect(wm3.size()).toBe(3);
  });
});

describe("RAG 切分", () => {
  const markdown = `# 人工智能发展史

## 第一阶段：符号主义时代
1950年，阿兰·图灵发表了著名的论文，提出了"图灵测试"的概念。

### 主要成就
- 1956年达特茅斯会议

## 第二阶段：连接主义复兴
1986年，Rumelhart等人重新发现了反向传播算法。
`;

  it("splitMarkdownByHeadings：标题感知切分 + 标题路径", () => {
    const paragraphs = splitMarkdownByHeadings(markdown);
    expect(paragraphs.length).toBe(3);
    expect(paragraphs[0]!.headingPath).toBe("人工智能发展史 > 第一阶段：符号主义时代");
    expect(paragraphs[0]!.content).toContain("图灵测试");
    expect(paragraphs[2]!.content).toContain("反向传播");
  });

  it("无标题纯文本：整段兜底", () => {
    const paragraphs = splitMarkdownByHeadings("这是一段没有任何标题结构的普通文本。");
    expect(paragraphs.length).toBe(1);
    expect(paragraphs[0]!.headingPath).toBeNull();
  });

  it("chunkParagraphs：控制块 Token 预算并保留重叠", () => {
    const text = Array.from({ length: 6 }, (_, i) => `段落${i}：` + "内容".repeat(5)).join("\n\n");
    const paragraphs = splitMarkdownByHeadings(text);
    const chunks = chunkParagraphs(paragraphs, 30, 15);
    // 每个段落约 14 tokens：30 的预算装 2 段，15 的重叠预算恰好保住上一块最后一段
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every((c) => approxTokenLen(c.content) <= 44)).toBe(true);
    // 相邻块有重叠：前一块的结尾出现在后一块的开头
    const overlapTail = chunks[0]!.content.split("\n\n").at(-1)!;
    expect(chunks[1]!.content.startsWith(overlapTail)).toBe(true);
  });
});

describe("记忆整合", () => {
  it("consolidateFacts：过滤低重要性 + 判重 + 合并", async () => {
    const extractor = new FakeFactExtractor([
      { content: "用户张三是一名 Python 开发者", importance: 0.9, category: "personal_info" },
      { content: "用户周末喜欢爬山", importance: 0.4, category: "user_preference" },
      // 与第 1 条完全相同 → 判重
      { content: "用户张三是一名 Python 开发者", importance: 0.95, category: "personal_info" },
      // 与第 1 条高度相似 → 合并
      { content: "用户张三是一名 Python 开发者（后端方向）", importance: 0.75, category: "personal_info" },
    ]);
    const facts = await extractor.extract("（任意对话）");
    const store = new LongTermMemoryStore();
    const outcomes = consolidateFacts(facts, store, 0.5);

    expect(outcomes.map((o) => o.status)).toEqual(["added", "skipped", "duplicate", "merged"]);
    expect(store.size()).toBe(1);
    // 判重时重要性被提升到 0.95
    expect(store.all()[0]!.importance).toBe(0.95);
  });

  it("LongTermMemoryStore：语义检索返回相关事实", async () => {
    const store = new LongTermMemoryStore();
    store.add({ content: "用户正在学习 TypeScript", importance: 0.7 });
    store.add({ content: "公司下个月迁移到微服务架构", importance: 0.85 });
    const hits = store.search("用户学什么编程语言", 1);
    expect(hits.length).toBe(1);
    expect(hits[0]!.fact.content).toContain("TypeScript");
  });
});
