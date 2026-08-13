/**
 * 第十二章：报告输出工具（零依赖）
 *
 * 提供终端表格（CJK 对齐）、进度条、百分比格式化与 JSON 报告导出，
 * 供 eval-harness.ts / llm-judge.ts / data-generation.ts 共用。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 判断当前模块是否被直接运行（如 npx tsx <file>.ts），
 * 而非被其他模块 import —— 避免「import 一个模块却顺带跑完它的演示」。
 */
export function isDirectRun(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(entry);
  } catch {
    return false;
  }
}

/** 字符显示宽度：CJK 等全角字符按 2 列计，保证表格对齐 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿豈-﫿＀-￯]/.test(ch)
      ? 2
      : 1;
  }
  return width;
}

/** 按显示宽度右填充（不足补空格） */
export function padRight(text: string, width: number): string {
  const gap = width - displayWidth(text);
  return text + (gap > 0 ? " ".repeat(gap) : " ");
}

/** 数值 → 百分比字符串，如 0.5 → "50.0%" */
export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** 渲染文本进度条：rate ∈ [0,1] */
export function renderBar(rate: number, width = 20): string {
  const clamped = Math.min(Math.max(rate, 0), 1);
  const filled = Math.round(clamped * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

/** 按显示宽度截断（超出部分以 … 结尾） */
export function truncate(text: string, maxWidth: number): string {
  if (displayWidth(text) <= maxWidth) return text;
  let out = "";
  let width = 0;
  for (const ch of text) {
    const w = displayWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return out + "…";
}

/** 生成 Markdown 风格终端表格（列宽按显示宽度自适应） */
export function formatTable(headers: string[], rows: string[][]): string {
  const cols = headers.length;
  const widths = headers.map((h, i) =>
    Math.max(displayWidth(h), ...rows.map((r) => displayWidth(r[i] ?? ""))),
  );
  const border = "+" + widths.map((w) => "-".repeat(w + 2)).join("+") + "+";
  const line = (cells: string[]) =>
    "| " + cells.map((c, i) => padRight(c, widths[i] ?? 0)).join(" | ") + " |";
  return [border, line(headers), border, ...rows.map(line), border].join("\n");
}

/** 本地时间戳，如 2026-08-13 12:00:00 */
export function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 将数据以 JSON 格式写入文件（自动建目录），返回绝对路径 */
export async function writeJsonReport(data: unknown, filePath: string): Promise<string> {
  const abs = resolve(filePath);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, JSON.stringify(data, null, 2), "utf8");
  return abs;
}
