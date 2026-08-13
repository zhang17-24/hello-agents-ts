/**
 * 第 7 章：自定义计算器工具（对应原书 my_calculator_tool.py）
 *
 * 原书用 Python 的 ast 模块做安全表达式求值；
 * TS 版演示同样的核心思想：白名单 + 受控求值环境，
 * 拒绝任意代码执行，同时支持常用数学函数。
 *
 * 与核心库内置 calculatorTool（src/tools/calculator.ts）的区别：
 * 本文件把求值逻辑完整展开，便于你学习「如何从零写一个安全工具」。
 */
import { ToolError } from "../../../src/index.js";
import type { Tool } from "../../../src/index.js";

type MyCalculatorArgs = {
  /** 算术表达式，如 "2 + 3 * 4" */
  expression: string;
};

/** 允许出现在表达式中的字符（数字、运算符、括号、函数名） */
const ALLOWED_PATTERN = /^[\d+\-*/().,%^\sA-Za-z]+$/;

/** 允许调用的数学函数白名单 */
const MATH_SCOPE: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log,
  log10: Math.log10,
  exp: Math.exp,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
};

/** 允许的常量 */
const MATH_CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function evaluate(expression: string): number {
  if (!expression.trim()) {
    throw new ToolError("my_calculator", "计算表达式不能为空");
  }
  if (!ALLOWED_PATTERN.test(expression)) {
    throw new ToolError("my_calculator", `表达式包含非法字符：${expression}`);
  }
  // 数学惯例的 ^ 转 **；逗号转不了，明确报错
  const normalized = expression.replace(/\^/g, "**");
  if (normalized.includes(",")) {
    throw new ToolError("my_calculator", "不支持逗号表达式");
  }

  const scopeNames = [...Object.keys(MATH_SCOPE), ...Object.keys(MATH_CONSTANTS)];
  const scopeValues = [...Object.values(MATH_SCOPE), ...Object.values(MATH_CONSTANTS)];
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(...scopeNames, `"use strict"; return (${normalized});`);
  const result = fn(...scopeValues) as unknown;
  if (typeof result !== "number" || !Number.isFinite(result)) {
    throw new ToolError("my_calculator", `表达式无法求值：${expression}`);
  }
  return result;
}

export const myCalculatorTool: Tool<MyCalculatorArgs, string> = {
  name: "my_calculator",
  description:
    "计算数学表达式。支持四则运算、括号、幂(^)以及常用函数(sqrt/abs/sin/cos/log/exp 等)。" +
    "当需要精确算术结果时调用此工具。",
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
  execute(args: MyCalculatorArgs): string {
    return String(evaluate(args.expression));
  },
};
