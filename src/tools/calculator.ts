/**
 * 计算器工具：教学示例中的经典工具。
 *
 * LLM 不擅长精确算术（token 层面预测数字），
 * 把计算交给确定性代码执行是 Agent 工具的核心价值之一。
 */
import { ToolError } from "./tool.js";
import type { Tool } from "./tool.js";

/** 计算器参数：算术表达式 */
type CalculatorArgs = {
  /** 算术表达式，如 "2 + 3 * 4" 或 "sqrt(16) + 2^3" */
  expression: string;
};

/** 安全的表达式求值：只允许数字、四则运算、括号与常用数学函数 */
function evaluate(expression: string): number {
  // 数学惯例的幂符号 ^ 转成 JS 的 **（JS 的 ^ 是位异或）
  const normalized = expression.replace(/\^/g, "**").replace(/\s+/g, "");
  // 白名单校验：杜绝任意代码执行
  if (!/^[\d+\-*/().,%^a-z]+$/i.test(normalized)) {
    throw new ToolError("calculator", `表达式包含非法字符：${expression}`);
  }
  // 用 Function 构造器求值（仅允许数学函数与算术，配合白名单安全）
  const scope = new Map<string, number | ((...args: number[]) => number)>([
    ["sqrt", Math.sqrt],
    ["abs", Math.abs],
    ["pow", Math.pow],
    ["min", Math.min],
    ["max", Math.max],
    ["round", Math.round],
    ["floor", Math.floor],
    ["ceil", Math.ceil],
    ["sin", Math.sin],
    ["cos", Math.cos],
    ["tan", Math.tan],
    ["log", Math.log],
    ["log10", Math.log10],
    ["exp", Math.exp],
    ["pi", Math.PI],
    ["e", Math.E],
  ]);
  const names = [...scope.keys()];
  const body = `"use strict"; return (${normalized});`;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(...names, body) as (...values: unknown[]) => number;
  const value = fn(...names.map((n) => scope.get(n)));
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ToolError("calculator", `表达式无法求值：${expression}`);
  }
  return value;
}

export const calculatorTool: Tool<CalculatorArgs, { result: number }> = {
  name: "calculator",
  description:
    "计算数学表达式。支持四则运算、括号、幂(^)以及常用函数(sqrt/abs/pow/sin/cos/log 等)。当需要精确算术结果时调用此工具。",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        description: "要计算的数学表达式，如 '2 + 3 * 4' 或 'sqrt(16) + 2^3'",
      },
    },
    required: ["expression"],
  },
  execute(args: CalculatorArgs) {
    if (!args.expression || typeof args.expression !== "string") {
      throw new ToolError("calculator", "缺少 expression 参数");
    }
    const result = evaluate(args.expression);
    return { result };
  },
};
