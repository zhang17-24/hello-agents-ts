/**
 * 第 9 章：NoteTool —— 结构化笔记工具（对应原书 hello_agents/tools/builtin/note_tool.py）
 *
 * 为"长时程任务"提供结构化外部记忆：每个笔记是一个独立的 .md 文件，
 * 头部用 YAML 前置元数据记录关键信息（id/title/type/tags/时间戳），
 * 正文是 Markdown；同时维护 notes_index.json 索引用于快速检索。
 * 结合了人类可读性、版本控制友好性和易于回注上下文的特性。
 *
 * 与原书的差异：Python 版用 PyYAML 读写前置元数据，本项目零运行时依赖，
 * 因此内置了一个极简的前置元数据序列化/解析器（只处理我们写入的
 * 字符串与字符串数组两种值——格式固定、够用且完全可控）。
 *
 * 纯本地、零依赖、无需 API key。运行：
 *   npx tsx chapters/chapter09-context-engineering/code/note-tool.ts
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tool } from "../../../src/index.js";

/** 笔记元数据（与索引文件中的记录一一对应） */
export interface NoteMeta {
  id: string;
  title: string;
  type: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  filePath: string;
}

/** 笔记详情：元数据 + Markdown 正文 */
export interface NoteDetail {
  metadata: NoteMeta;
  content: string;
}

/** 笔记类型：task_state / conclusion / blocker / action / reference / general */
export const NOTE_TYPES = ["task_state", "conclusion", "blocker", "action", "reference", "general"] as const;

/** 笔记摘要统计 */
export interface NoteSummary {
  totalNotes: number;
  typeDistribution: Record<string, number>;
  recentNotes: Array<{ id: string; title: string; type: string; updatedAt: string }>;
}

// ── 极简 YAML 前置元数据（零依赖） ─────────────────────────────────

function formatDateTime(d: Date): string {
  return d.toISOString();
}

/** 把单个元数据值序列化为 YAML 标量 */
function yamlValue(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.join(", ")}]`;
  // 字符串：不含特殊字符可不加引号；一律加引号最稳妥
  return JSON.stringify(String(value));
}

/** 序列化前置元数据块 */
export function buildFrontMatter(meta: NoteMeta): string {
  const lines = [
    `id: ${yamlValue(meta.id)}`,
    `title: ${yamlValue(meta.title)}`,
    `type: ${yamlValue(meta.type)}`,
    `tags: ${yamlValue(meta.tags)}`,
    `created_at: ${yamlValue(meta.createdAt)}`,
    `updated_at: ${yamlValue(meta.updatedAt)}`,
  ];
  return `---\n${lines.join("\n")}\n---\n\n`;
}

/** 解析前置元数据（只解析我们自己写入的固定键） */
export function parseFrontMatter(raw: string): { meta: Partial<NoteMeta>; body: string } {
  const lines = raw.split("\n");
  if (lines[0] !== "---") return { meta: {}, body: raw.trim() };

  const meta: Record<string, string> = {};
  let endIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      endIndex = i;
      break;
    }
    const match = /^([\w-]+):\s*(.*)$/.exec(lines[i] ?? "");
    if (match) {
      const key = match[1] ?? "";
      const rawValue = match[2] ?? "";
      // 数组：[a, b] → 去掉方括号；引号字符串 → 去引号
      let value = rawValue.trim();
      if (value.startsWith("[") && value.endsWith("]")) {
        value = value.slice(1, -1).trim();
      } else {
        value = value.replace(/^"(.*)"$/, "$1");
      }
      meta[key] = value;
    }
  }

  if (endIndex === -1) return { meta: {}, body: raw.trim() };

  const parsed: Partial<NoteMeta> = {};
  if (meta.id !== undefined) parsed.id = meta.id;
  if (meta.title !== undefined) parsed.title = meta.title;
  if (meta.type !== undefined) parsed.type = meta.type;
  if (meta.tags !== undefined) {
    parsed.tags = meta.tags === "" ? [] : meta.tags.split(",").map((t) => t.trim()).filter(Boolean);
  }
  if (meta.created_at !== undefined) parsed.createdAt = meta.created_at;
  if (meta.updated_at !== undefined) parsed.updatedAt = meta.updated_at;

  const body = lines.slice(endIndex + 1).join("\n").trim();
  return { meta: parsed, body };
}

// ── NoteTool ─────────────────────────────────────────────────────────

/**
 * NoteTool：结构化笔记工具。
 * 存储结构：workspace/notes_index.json + workspace/<note_id>.md
 */
export class NoteTool {
  private readonly workspace: string;
  private readonly notesDir: string;
  private readonly indexPath: string;
  private index: Map<string, NoteMeta> = new Map();

  private constructor(workspace: string) {
    this.workspace = path.resolve(workspace);
    this.notesDir = path.join(this.workspace, "notes");
    this.indexPath = path.join(this.notesDir, "notes_index.json");
  }

  /** 工厂方法：创建目录结构并加载索引 */
  static async open(workspace: string): Promise<NoteTool> {
    const tool = new NoteTool(workspace);
    await fs.mkdir(tool.notesDir, { recursive: true });
    await tool.loadIndex();
    return tool;
  }

  private async loadIndex(): Promise<void> {
    try {
      const raw = await fs.readFile(this.indexPath, "utf-8");
      const entries = JSON.parse(raw) as Record<string, NoteMeta>;
      for (const [id, meta] of Object.entries(entries)) this.index.set(id, meta);
    } catch {
      // 索引不存在（首次使用），从空索引开始
      this.index = new Map();
    }
  }

  private async saveIndex(): Promise<void> {
    const entries: Record<string, NoteMeta> = {};
    for (const [id, meta] of this.index) entries[id] = meta;
    await fs.writeFile(this.indexPath, JSON.stringify(entries, null, 2), "utf-8");
  }

  /** 生成唯一 ID：note_<时间戳>_<序号>（与原书一致） */
  private generateId(): string {
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, "").replace(/(\d{8})(\d{6})/, "$1_$2");
    let seq = this.index.size;
    let id = `note_${stamp}_${seq}`;
    while (this.index.has(id)) {
      seq++;
      id = `note_${stamp}_${seq}`;
    }
    return id;
  }

  // ── (1) create：创建笔记 ──────────────────────────────────────────
  async create(options: {
    title: string;
    content: string;
    noteType?: string;
    tags?: string[];
  }): Promise<NoteMeta> {
    const now = new Date();
    const meta: NoteMeta = {
      id: this.generateId(),
      title: options.title,
      type: options.noteType ?? "general",
      tags: options.tags ?? [],
      createdAt: formatDateTime(now),
      updatedAt: formatDateTime(now),
      filePath: path.join(this.notesDir, ""), // 占位，下面填真实文件名
    };
    meta.filePath = path.join(this.notesDir, `${meta.id}.md`);

    const mdContent = `${buildFrontMatter(meta)}# ${meta.title}\n\n${options.content.trim()}\n`;
    await fs.writeFile(meta.filePath, mdContent, "utf-8");

    this.index.set(meta.id, meta);
    await this.saveIndex();
    return meta;
  }

  // ── (2) read：读取笔记 ────────────────────────────────────────────
  async read(noteId: string): Promise<NoteDetail> {
    const meta = this.index.get(noteId);
    if (!meta) throw new Error(`笔记不存在：${noteId}`);

    const raw = await fs.readFile(meta.filePath, "utf-8");
    const { meta: fileMeta, body } = parseFrontMatter(raw);

    // 文件元数据优先（笔记文件是人类可编辑的），缺字段回退到索引
    const merged: NoteMeta = {
      id: fileMeta.id ?? meta.id,
      title: fileMeta.title ?? meta.title,
      type: fileMeta.type ?? meta.type,
      tags: fileMeta.tags ?? meta.tags,
      createdAt: fileMeta.createdAt ?? meta.createdAt,
      updatedAt: fileMeta.updatedAt ?? meta.updatedAt,
      filePath: meta.filePath,
    };
    return { metadata: merged, content: body };
  }

  // ── (3) update：更新笔记 ──────────────────────────────────────────
  async update(
    noteId: string,
    changes: { title?: string; content?: string; noteType?: string; tags?: string[] },
  ): Promise<NoteMeta> {
    const existing = this.index.get(noteId);
    if (!existing) throw new Error(`笔记不存在：${noteId}`);

    const current = await this.read(noteId);
    const meta: NoteMeta = {
      ...existing,
      title: changes.title ?? current.metadata.title,
      type: changes.noteType ?? current.metadata.type,
      tags: changes.tags ?? current.metadata.tags,
      updatedAt: formatDateTime(new Date()),
    };
    const content = changes.content !== undefined ? changes.content : current.content;

    const mdContent = `${buildFrontMatter(meta)}# ${meta.title}\n\n${content.trim()}\n`;
    await fs.writeFile(meta.filePath, mdContent, "utf-8");

    this.index.set(meta.id, meta);
    await this.saveIndex();
    return meta;
  }

  // ── (4) search：搜索笔记 ──────────────────────────────────────────
  async search(options: { query: string; limit?: number; noteType?: string; tags?: string[] }): Promise<NoteDetail[]> {
    const query = options.query.toLowerCase();
    const results: NoteDetail[] = [];

    for (const meta of this.index.values()) {
      if (options.noteType && meta.type !== options.noteType) continue;
      if (options.tags && options.tags.length > 0) {
        const noteTags = new Set(meta.tags);
        if (!options.tags.some((t) => noteTags.has(t))) continue;
      }

      try {
        const note = await this.read(meta.id);
        if (
          query === "" ||
          meta.title.toLowerCase().includes(query) ||
          note.content.toLowerCase().includes(query)
        ) {
          results.push(note);
        }
      } catch (err) {
        console.error(`[WARNING] 读取笔记 ${meta.id} 失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    results.sort((a, b) => b.metadata.updatedAt.localeCompare(a.metadata.updatedAt));
    return results.slice(0, options.limit ?? 10);
  }

  // ── (5) list：列出笔记 ────────────────────────────────────────────
  async list(options: { noteType?: string; tags?: string[]; limit?: number } = {}): Promise<NoteMeta[]> {
    const results: NoteMeta[] = [];
    for (const meta of this.index.values()) {
      if (options.noteType && meta.type !== options.noteType) continue;
      if (options.tags && options.tags.length > 0) {
        const noteTags = new Set(meta.tags);
        if (!options.tags.some((t) => noteTags.has(t))) continue;
      }
      results.push(meta);
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results.slice(0, options.limit ?? 20);
  }

  // ── (6) summary：笔记摘要统计 ─────────────────────────────────────
  async summary(): Promise<NoteSummary> {
    const typeDistribution: Record<string, number> = {};
    const all = [...this.index.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    for (const meta of all) {
      typeDistribution[meta.type] = (typeDistribution[meta.type] ?? 0) + 1;
    }

    return {
      totalNotes: all.length,
      typeDistribution,
      recentNotes: all.slice(0, 5).map((meta) => ({
        id: meta.id,
        title: meta.title,
        type: meta.type,
        updatedAt: meta.updatedAt,
      })),
    };
  }

  // ── (7) delete：删除笔记 ──────────────────────────────────────────
  async delete(noteId: string): Promise<void> {
    const meta = this.index.get(noteId);
    if (!meta) throw new Error(`笔记不存在：${noteId}`);
    await fs.rm(meta.filePath, { force: true });
    this.index.delete(noteId);
    await this.saveIndex();
  }
}

// ── Tool 封装：注册给 ReActAgent 使用 ──────────────────────────────
// 注意：工具 execute 返回字符串，且按核心库约定"永不抛异常"，
// 错误以 "Error: ..." 文本回传模型，让 Agent 可以自行纠正。

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`参数 ${field} 必须是字符串`);
  return value;
}

function asStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`参数 ${field} 必须是字符串数组`);
  }
  return value as string[];
}

/** 把 NoteTool 包装成核心库 Tool 接口（action 分发，对应原书 notes.run({action: ...})） */
export function createNoteTool(source: NoteTool | string): Tool {
  let noteToolPromise: Promise<NoteTool> | null = null;
  const getTool = (): Promise<NoteTool> => {
    // 传入实例则直接复用（保证与调用方看到同一份内存索引）；
    // 传入目录路径则懒加载打开（工具在 Agent 内独立使用）。
    if (source instanceof NoteTool) return Promise.resolve(source);
    noteToolPromise ??= NoteTool.open(source);
    return noteToolPromise;
  };

  return {
    name: "note_tool",
    description:
      "结构化笔记工具，用于长时程任务的持久化记录与检索。" +
      "action 可选：create（创建，需要 title/content，可选 note_type/tags）、" +
      "read（读取，需要 note_id）、update（更新，需要 note_id 及要修改的字段）、" +
      "search（搜索，需要 query）、list（列出，可选 note_type 过滤）、" +
      "summary（统计）、delete（删除，需要 note_id）。" +
      "note_type 建议取值：task_state（任务状态）/ conclusion（结论）/ blocker（阻塞项）/ action（行动计划）/ reference（参考资料）/ general。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", description: "操作类型：create/read/update/search/list/summary/delete" },
        note_id: { type: "string", description: "笔记 ID（read/update/delete 需要）" },
        title: { type: "string", description: "笔记标题（create 需要）" },
        content: { type: "string", description: "笔记正文，Markdown 格式（create 需要）" },
        note_type: { type: "string", description: "笔记类型（可选）" },
        tags: { type: "array", items: { type: "string" }, description: "标签列表（可选）" },
        query: { type: "string", description: "搜索关键词（search 需要）" },
        limit: { type: "number", description: "返回数量限制，默认 10" },
      },
      required: ["action"],
    },
    async execute(rawArgs: Record<string, unknown>): Promise<string> {
      try {
        const notes = await getTool();
        return await executeNoteAction(notes, rawArgs);
      } catch (err) {
        return `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}

/** note_tool 工具的 action 分发逻辑（供 createNoteTool 复用） */
async function executeNoteAction(notes: NoteTool, rawArgs: Record<string, unknown>): Promise<string> {
  const action = asString(rawArgs.action, "action");

  switch (action) {
    case "create": {
      const title = asString(rawArgs.title, "title");
      const content = asString(rawArgs.content, "content");
      const meta = await notes.create({
        title,
        content,
        noteType: rawArgs.note_type === undefined ? undefined : asString(rawArgs.note_type, "note_type"),
        tags: asStringArray(rawArgs.tags, "tags"),
      });
      return `✅ 笔记创建成功，ID: ${meta.id}（类型: ${meta.type}）`;
    }
    case "read": {
      const noteId = asString(rawArgs.note_id, "note_id");
      const note = await notes.read(noteId);
      return `📄 笔记 [${note.metadata.title}]（类型: ${note.metadata.type}）\n\n${note.content}`;
    }
    case "update": {
      const noteId = asString(rawArgs.note_id, "note_id");
      const meta = await notes.update(noteId, {
        title: rawArgs.title === undefined ? undefined : asString(rawArgs.title, "title"),
        content: rawArgs.content === undefined ? undefined : asString(rawArgs.content, "content"),
        noteType: rawArgs.note_type === undefined ? undefined : asString(rawArgs.note_type, "note_type"),
        tags: asStringArray(rawArgs.tags, "tags"),
      });
      return `✅ 笔记已更新：${meta.title}`;
    }
    case "search": {
      const query = asString(rawArgs.query, "query");
      const limit = typeof rawArgs.limit === "number" ? rawArgs.limit : 10;
      const results = await notes.search({
        query,
        limit,
        noteType: rawArgs.note_type === undefined ? undefined : asString(rawArgs.note_type, "note_type"),
        tags: asStringArray(rawArgs.tags, "tags"),
      });
      if (results.length === 0) return "未找到匹配的笔记。";
      return results
        .map((n) => `- [${n.metadata.id}] ${n.metadata.title}（${n.metadata.type}）\n${n.content.slice(0, 200)}`)
        .join("\n\n");
    }
    case "list": {
      const metas = await notes.list({
        noteType: rawArgs.note_type === undefined ? undefined : asString(rawArgs.note_type, "note_type"),
        tags: asStringArray(rawArgs.tags, "tags"),
        limit: typeof rawArgs.limit === "number" ? rawArgs.limit : 20,
      });
      if (metas.length === 0) return "暂无笔记。";
      return metas.map((m) => `- [${m.id}] ${m.title}（${m.type}）${m.updatedAt}`).join("\n");
    }
    case "summary": {
      const summary = await notes.summary();
      return JSON.stringify(summary, null, 2);
    }
    case "delete": {
      const noteId = asString(rawArgs.note_id, "note_id");
      const note = await notes.read(noteId);
      await notes.delete(noteId);
      return `✅ 笔记已删除：${note.metadata.title}`;
    }
    default:
      return `Error: 未知操作 "${action}"，支持：create/read/update/search/list/summary/delete`;
  }
}

// ── 完整演示（无需 API key） ─────────────────────────────────────────
async function main() {
  console.log("=".repeat(80));
  console.log("NoteTool 基本操作示例");
  console.log("=".repeat(80) + "\n");

  // 演示使用系统临时目录，避免污染项目目录
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hello-agents-ch9-notes-"));
  const notes = await NoteTool.open(workspace);
  console.log(`工作目录：${workspace}\n`);

  // 1. 创建笔记
  console.log("1. 创建笔记...");
  const note1 = await notes.create({
    title: "重构项目 - 第一阶段",
    content: `## 完成情况
已完成数据模型层的重构，测试覆盖率达到 85%。

## 下一步
重构业务逻辑层`,
    noteType: "task_state",
    tags: ["refactoring", "phase1"],
  });
  console.log(`✅ 笔记创建成功，ID: ${note1.id}\n`);

  const note2 = await notes.create({
    title: "依赖冲突问题",
    content: `## 问题描述
发现某些第三方库版本不兼容，需要解决。

## 影响范围
业务逻辑层的 3 个模块

## 下一步
1. 使用虚拟环境隔离
2. 锁定版本
3. 分析依赖树`,
    noteType: "blocker",
    tags: ["dependency", "urgent"],
  });
  console.log(`✅ 笔记创建成功，ID: ${note2.id}\n`);

  // 2. 读取笔记
  console.log("2. 读取笔记...");
  const detail = await notes.read(note1.id);
  console.log(`标题：${detail.metadata.title}`);
  console.log(`类型：${detail.metadata.type}，标签：[${detail.metadata.tags.join(", ")}]`);
  console.log(`正文：\n${detail.content}\n`);

  // 3. 更新笔记
  console.log("3. 更新笔记...");
  const updated = await notes.update(note1.id, {
    content: `## 完成情况
已完成数据模型层的重构，测试覆盖率达到 85%。

## 问题
遇到依赖版本冲突，已记录到单独笔记。

## 下一步
先解决依赖冲突，再继续重构业务逻辑层`,
  });
  console.log(`✅ 笔记已更新：${updated.title}（updated_at: ${updated.updatedAt}）\n`);

  // 4. 搜索笔记
  console.log("4. 搜索笔记（关键词「依赖」）...");
  const searchResults = await notes.search({ query: "依赖", limit: 5 });
  for (const r of searchResults) {
    console.log(`- [${r.metadata.id}] ${r.metadata.title}（${r.metadata.type}）`);
  }
  console.log();

  // 5. 列出笔记
  console.log("5. 列出所有 blocker 类型的笔记...");
  const blockers = await notes.list({ noteType: "blocker" });
  for (const b of blockers) {
    console.log(`- [${b.id}] ${b.title}（标签: ${b.tags.join(", ")}）`);
  }
  console.log();

  // 6. 笔记摘要
  console.log("6. 生成笔记摘要...");
  const summary = await notes.summary();
  console.log(JSON.stringify(summary, null, 2));
  console.log();

  // 7. 删除笔记
  console.log("7. 删除笔记（演示）...");
  await notes.delete(note2.id);
  const afterDelete = await notes.summary();
  console.log(`✅ 笔记已删除：${note2.title}，剩余 ${afterDelete.totalNotes} 篇\n`);

  console.log("=".repeat(80));
  console.log("NoteTool 操作演示完成！");
  console.log(`笔记以 Markdown + 前置元数据形式保存在：${path.join(workspace, "notes")}`);
  console.log("=".repeat(80));
}

// 仅当直接执行本文件时运行演示（被 import 时静默，方便测试引用）
const isMain = process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
