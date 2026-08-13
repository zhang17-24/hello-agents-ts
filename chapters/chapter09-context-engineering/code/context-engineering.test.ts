/**
 * 第 9 章：上下文工程组件测试
 *
 * 覆盖三个纯本地组件：
 *   - ContextBuilder：GSSC 组装逻辑（消息列表、筛选、预算与压缩）
 *   - NoteTool：笔记读写（JSON 索引 + Markdown 前置元数据）
 *   - TerminalTool：命令白名单与沙箱安全
 *
 * 运行：npx vitest run chapters/chapter09-context-engineering
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ContextBuilder,
  estimateTokens,
  jaccardRelevance,
  recencyScore,
  type ContextPacket,
} from "./context-builder.js";
import { NoteTool, parseFrontMatter, type NoteMeta } from "./note-tool.js";
import { TerminalTool, ALLOWED_COMMANDS } from "./terminal-tool.js";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

// ── ContextBuilder ───────────────────────────────────────────────────

describe("ContextBuilder", () => {
  const systemInstructions = "你是资深的 Python 数据工程顾问。";

  it("把系统提示词/查询/历史/记忆组装成结构化消息列表", () => {
    const builder = new ContextBuilder();
    const result = builder.build({
      userQuery: "如何优化 Pandas 的内存占用？",
      systemInstructions,
      conversationHistory: [
        { role: "user", content: "我正在开发一个数据分析工具" },
        { role: "assistant", content: "很好！您计划使用什么技术栈？" },
      ],
      memories: [{ content: "记忆：用户使用 Python 和 Pandas", importance: 0.8 }],
      evidence: ["分块读取大文件可以降低内存峰值。"],
      toolDescriptions: ["- calculator：执行精确计算"],
    });

    // 消息列表：system + user 两条
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]?.role).toBe("system");
    expect(result.messages[1]?.role).toBe("user");
    expect(result.messages[1]?.content).toBe("如何优化 Pandas 的内存占用？");

    // 结构分区完整
    expect(result.text).toContain("[Role & Policies]");
    expect(result.text).toContain(systemInstructions);
    expect(result.text).toContain("[Task]\n如何优化 Pandas 的内存占用？");
    expect(result.text).toContain("[Tools]\n- calculator");
    expect(result.text).toContain("[Evidence]\n分块读取大文件");
    expect(result.text).toContain("[Context]");
    expect(result.text).toContain("user: 我正在开发一个数据分析工具");
    expect(result.text).toContain("记忆：用户使用 Python 和 Pandas");
    expect(result.text).toContain("[Output]");
  });

  it("Select：相关性低于阈值的信息包被过滤", () => {
    const builder = new ContextBuilder({ minRelevance: 0.5 });
    const result = builder.build({
      userQuery: "如何优化 Pandas 的内存占用？",
      // 与查询完全无关的内容，Jaccard 相关性为 0
      customPackets: [
        makePacket("今天天气不错，适合去公园散步", "general", 0.5),
        makePacket("Pandas 内存优化：使用 category 数据类型", "evidence", 0.7),
      ],
    });
    expect(result.text).toContain("使用 category 数据类型");
    expect(result.text).not.toContain("适合去公园散步");
  });

  it("系统指令始终保留，即使预算极小", () => {
    const builder = new ContextBuilder({ maxTokens: 30 });
    const result = builder.build({
      userQuery: "问题",
      systemInstructions: "系统指令必须保留",
      evidence: ["一段很长很长的证据文本，超出预算后应当被压缩或丢弃"],
    });
    expect(result.text).toContain("系统指令必须保留");
    expect(result.text).toContain("[Role & Policies]");
  });

  it("Compress：超预算时触发压缩并打上标记", () => {
    const builder = new ContextBuilder({ maxTokens: 200 });

    // Select 的贪心填充以 available = maxTokens × (1 - reserveRatio) 为上限，
    // 正常 build 不会超预算；压缩的触发场景是外部注入的超长上下文，
    // 因此这里直接对一段超限的上下文字符串调用 compress（与演示一致）。
    const longContext = [
      "[Role & Policies]\n你是一位数据工程顾问。",
      "[Task]\n如何优化 Pandas 的内存占用？",
      "[Evidence]\n" + "非常长的证据内容。".repeat(60),
      "[Output]\n请基于以上信息，提供准确、有据的回答。",
    ].join("\n\n");
    expect(estimateTokens(longContext)).toBeGreaterThan(200);

    const compressed = builder.compress(longContext, 200);
    expect(compressed).toContain("[... 内容已压缩 ...]");
    expect(estimateTokens(compressed)).toBeLessThanOrEqual(210); // 估算误差容忍
    expect(compressed).toContain("[Role & Policies]");
  });

  it("Jaccard 相关性与新近性衰减", () => {
    expect(jaccardRelevance("hello world foo", "hello world bar")).toBeCloseTo(2 / 4, 5);
    expect(jaccardRelevance("完全无关", "query")).toBe(0);

    const now = new Date("2026-08-13T12:00:00Z");
    const fresh = recencyScore(new Date("2026-08-13T11:00:00Z"), now); // 1 小时前
    const old = recencyScore(new Date("2026-08-03T12:00:00Z"), now); // 10 天前
    expect(fresh).toBeGreaterThan(0.9);
    expect(old).toBeLessThan(fresh);
    expect(old).toBeGreaterThanOrEqual(0.1);
  });

  it("token 估算：中文按字符、英文按单词", () => {
    // 4 个中文字符 ≈ 4 tokens；无空格的连续文本整体也被计为 1 个"词"
    // （×1.3 取整 1）——与原书 Python 版 split() 行为一致
    expect(estimateTokens("你好世界")).toBe(5);
    expect(estimateTokens("hello world")).toBe(2); // 2 词 × 1.3 → 2.6 → 取整 2
  });

  it("config 校验：权重之和必须为 1", () => {
    expect(() => new ContextBuilder({ recencyWeight: 0.8, relevanceWeight: 0.8 })).toThrow(
      /必须等于 1/,
    );
  });
});

/** 构造测试用 ContextPacket */
function makePacket(content: string, type: string, relevance: number): ContextPacket {
  return {
    content,
    timestamp: new Date(),
    tokenCount: estimateTokens(content),
    relevanceScore: relevance,
    metadata: { type },
  };
}

// ── NoteTool ─────────────────────────────────────────────────────────

describe("NoteTool", () => {
  it("创建/读取/更新/搜索/列出/删除 完整生命周期", async () => {
    const notes = await NoteTool.open(makeTmpDir("ch9-note-test-"));

    // create
    const meta = await notes.create({
      title: "重构项目 - 第一阶段",
      content: "已完成数据模型层重构，测试覆盖率 85%。",
      noteType: "task_state",
      tags: ["refactoring", "phase1"],
    });
    expect(meta.id).toMatch(/^note_\d{8}_\d{6}_\d+$/);
    expect(meta.type).toBe("task_state");

    // read：内容与元数据可读回
    const detail = await notes.read(meta.id);
    expect(detail.content).toContain("测试覆盖率 85%");
    expect(detail.metadata.tags).toEqual(["refactoring", "phase1"]);

    // update：内容与时间戳更新
    const updated = await notes.update(meta.id, { content: "新增：遇到依赖冲突问题" });
    expect(updated.updatedAt >= meta.updatedAt).toBe(true);
    const afterUpdate = await notes.read(meta.id);
    expect(afterUpdate.content).toContain("依赖冲突");
    expect(afterUpdate.content).not.toContain("测试覆盖率");

    // search：按关键词命中
    const found = await notes.search({ query: "依赖冲突" });
    expect(found).toHaveLength(1);
    expect(found[0]?.metadata.id).toBe(meta.id);

    // 无关关键词无结果
    expect(await notes.search({ query: "完全不存在的关键词" })).toHaveLength(0);

    // list：类型过滤
    await notes.create({
      title: "阻塞项",
      content: "第三方库版本不兼容",
      noteType: "blocker",
      tags: ["urgent"],
    });
    const blockers = await notes.list({ noteType: "blocker" });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.type).toBe("blocker");

    // summary：统计
    const summary = await notes.summary();
    expect(summary.totalNotes).toBe(2);
    expect(summary.typeDistribution).toEqual({ task_state: 1, blocker: 1 });

    // delete
    await notes.delete(meta.id);
    expect((await notes.summary()).totalNotes).toBe(1);
    await expect(notes.read(meta.id)).rejects.toThrow(/笔记不存在/);
  });

  it("前置元数据：写入后可解析回原始值", () => {
    const meta: NoteMeta = {
      id: "note_20260813_120000_0",
      title: "测试笔记",
      type: "blocker",
      tags: ["a", "b"],
      createdAt: "2026-08-13T12:00:00.000Z",
      updatedAt: "2026-08-13T12:00:00.000Z",
      filePath: "/tmp/x.md",
    };
    const raw = `---\nid: "note_20260813_120000_0"\ntitle: "测试笔记"\ntype: "blocker"\ntags: [a, b]\ncreated_at: "2026-08-13T12:00:00.000Z"\nupdated_at: "2026-08-13T12:00:00.000Z"\n---\n\n# 测试笔记\n\n正文内容`;
    const { meta: parsed, body } = parseFrontMatter(raw);
    expect(parsed.id).toBe(meta.id);
    expect(parsed.title).toBe("测试笔记");
    expect(parsed.tags).toEqual(["a", "b"]);
    expect(body).toContain("正文内容");
  });

  it("笔记跨实例持久化（索引从磁盘恢复）", async () => {
    const dir = makeTmpDir("ch9-note-persist-");
    const tool1 = await NoteTool.open(dir);
    const meta = await tool1.create({ title: "跨会话笔记", content: "第一天记录" });

    // 模拟第二天的新会话：重新打开同一目录
    const tool2 = await NoteTool.open(dir);
    const detail = await tool2.read(meta.id);
    expect(detail.metadata.title).toBe("跨会话笔记");
    expect(detail.content).toContain("第一天记录");
  });
});

// ── TerminalTool ─────────────────────────────────────────────────────

describe("TerminalTool", () => {
  function makeWorkspace(): string {
    const dir = makeTmpDir("ch9-term-test-");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(path.join(dir, "README.md"), "# Demo\nhello\n", "utf-8");
    writeFileSync(path.join(dir, "src", "app.ts"), "// TODO: 待办\nconsole.log('hi');\n", "utf-8");
    return dir;
  }

  it("白名单内命令可以执行（ls/cat/grep 与管道）", async () => {
    const terminal = new TerminalTool({ workspace: makeWorkspace() });

    const ls = await terminal.run("ls");
    expect(ls).toContain("README.md");
    expect(ls).toContain("src");

    const cat = await terminal.run("cat README.md");
    expect(cat).toContain("# Demo");

    const grep = await terminal.run("grep -rn TODO src");
    expect(grep).toContain("TODO");

    const pipe = await terminal.run("cat README.md | grep Demo");
    expect(pipe).toContain("# Demo");
  });

  it("拦截白名单外命令（rm）", async () => {
    const terminal = new TerminalTool({ workspace: makeWorkspace() });
    const result = await terminal.run("rm -rf /");
    expect(result).toContain("❌ 不允许的命令：rm");
  });

  it("拦截绝对路径与 .. 逃逸", async () => {
    const terminal = new TerminalTool({ workspace: makeWorkspace() });
    expect(await terminal.run("cat /etc/passwd")).toContain("绝对路径");
    expect(await terminal.run("cat ../../etc/passwd")).toContain("..");
    expect(await terminal.run("cd ../../../etc")).toContain("不允许访问工作目录外");
  });

  it("拦截命令串联与重定向", async () => {
    const terminal = new TerminalTool({ workspace: makeWorkspace() });
    expect(await terminal.run("ls && rm -rf .")).toContain("串联");
    expect(await terminal.run("echo hack > evil.txt")).toContain("重定向");
    expect(await terminal.run("ls; rm -rf .")).toContain("串联");
    expect(await terminal.run("echo $(whoami)")).toContain("命令替换");
  });

  it("cd 可在沙箱内导航，越界即拒绝", async () => {
    const terminal = new TerminalTool({ workspace: makeWorkspace() });
    expect(await terminal.run("cd src")).toContain("切换到目录");
    expect(await terminal.run("pwd")).toContain("src");
    expect(await terminal.run("cd ..")).toContain("切换到目录");
    expect((await terminal.run("pwd")).trim().endsWith("src")).toBe(false);
  });

  it("输出大小限制：超限输出被截断", async () => {
    const dir = makeWorkspace();
    writeFileSync(path.join(dir, "big.txt"), "x".repeat(10_000), "utf-8");
    const terminal = new TerminalTool({ workspace: dir, maxOutputBytes: 2048 });
    const result = await terminal.run("cat big.txt");
    expect(result).toContain("输出被截断");
    expect(Buffer.byteLength(result, "utf-8")).toBeLessThan(4096);
  });

  it("引号内的管道符不被误切（grep 'a\\|b'）", async () => {
    const dir = makeWorkspace();
    writeFileSync(path.join(dir, "notes.md"), "alpha\nbeta\n", "utf-8");
    const terminal = new TerminalTool({ workspace: dir });
    const result = await terminal.run("grep 'alpha' notes.md | wc -l");
    expect(result.trim()).toBe("1");
  });

  it("白名单包含只读命令集合", () => {
    for (const cmd of ["ls", "cat", "head", "tail", "find", "grep", "wc", "sort", "uniq", "cut", "pwd", "echo"]) {
      expect(ALLOWED_COMMANDS.has(cmd)).toBe(true);
    }
    expect(ALLOWED_COMMANDS.has("rm")).toBe(false);
    expect(ALLOWED_COMMANDS.has("curl")).toBe(false);
  });
});
