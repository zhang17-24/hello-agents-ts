/**
 * 第 2 章：ELIZA 心理医生聊天机器人（对应原书 ELIZA.py 的 TS 移植）
 *
 * ELIZA 由 MIT 的 Joseph Weizenbaum 于 1966 年发布，是历史上第一个
 * 「聊天机器人」。它不「理解」任何语义，只靠关键词匹配 + 代词转换 +
 * 模板重组，营造出心理医生（DOCTOR 脚本）的共情假象。
 *
 * 运行：
 *   npx tsx chapters/chapter02-history/code/eliza.ts           # 交互式对话
 *   npx tsx chapters/chapter02-history/code/eliza.ts --demo    # 演示剧本（固定随机种子，输出可复现）
 *
 * 零运行时依赖：正则匹配（RegExp）与随机数均为 JS/Node 内置能力。
 */

import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";

// ---------------------------------------------------------------------------
// 规则库：按优先级排列（数组顺序即优先级，与 Python 版字典插入顺序一致）
// ---------------------------------------------------------------------------

/** 单条规则：正则模式 + 候选回应模板（{0} 会被捕获内容替换） */
interface Rule {
  readonly pattern: RegExp;
  readonly responses: readonly string[];
}

const rules: readonly Rule[] = [
  {
    pattern: /I need (.*)/i,
    responses: [
      "Why do you need {0}?",
      "Would it really help you to get {0}?",
      "Are you sure you need {0}?",
    ],
  },
  {
    pattern: /Why don't you (.*)\?/i,
    responses: [
      "Do you really think I don't {0}?",
      "Perhaps eventually I will {0}.",
      "Do you really want me to {0}?",
    ],
  },
  {
    pattern: /Why can't I (.*)\?/i,
    responses: [
      "Do you think you should be able to {0}?",
      "If you could {0}, what would you do?",
      "I don't know -- why can't you {0}?",
    ],
  },
  {
    pattern: /I am (.*)/i,
    responses: [
      "Did you come to me because you are {0}?",
      "How long have you been {0}?",
      "How do you feel about being {0}?",
    ],
  },
  {
    pattern: /.* mother .*/i,
    responses: [
      "Tell me more about your mother.",
      "What was your relationship with your mother like?",
      "How do you feel about your mother?",
    ],
  },
  {
    pattern: /.* father .*/i,
    responses: [
      "Tell me more about your father.",
      "How did your father make you feel?",
      "What has your father taught you?",
    ],
  },
  // 兜底规则：任何输入都能匹配（对应 Python 版 r'.*'）
  {
    pattern: /.*/,
    responses: [
      "Please tell me more.",
      "Let's change focus a bit... Tell me about your family.",
      "Can you elaborate on that?",
    ],
  },
];

// ---------------------------------------------------------------------------
// 代词转换：第一人称 ↔ 第二人称
// ---------------------------------------------------------------------------

const pronounSwap: Readonly<Record<string, string>> = {
  i: "you",
  you: "i",
  me: "you",
  my: "your",
  am: "are",
  are: "am",
  was: "were",
  "i'd": "you would",
  "i've": "you have",
  "i'll": "you will",
  yours: "mine",
  mine: "yours",
};

/** 对短语做词级的第一/第二人称转换（与 Python 版一致：先小写再逐词查表） */
function swapPronouns(phrase: string): string {
  const words = phrase
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return words.map((word) => pronounSwap[word] ?? word).join(" ");
}

// ---------------------------------------------------------------------------
// 随机工具：mulberry32 伪随机数发生器，演示模式用固定种子保证输出可复现
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 从数组中随机选一个元素（数组为空时抛错，正常流程不会发生） */
function pick<T>(items: readonly T[], rand: () => number): T {
  const index = Math.min(items.length - 1, Math.floor(rand() * items.length));
  const item = items[index];
  if (item === undefined) {
    throw new Error("pick: items must not be empty");
  }
  return item;
}

// ---------------------------------------------------------------------------
// 核心逻辑：respond（与 Python 版 respond 一一对应）
// ---------------------------------------------------------------------------

/**
 * 根据规则库生成回应：
 * 1. 按优先级顺序用正则匹配输入（第一个命中的规则胜出）；
 * 2. 取出捕获组内容（无捕获组则为空串）；
 * 3. 对捕获内容做代词转换；
 * 4. 从候选回应模板中随机选一条，用转换后的内容填充 {0}。
 */
function respond(userInput: string, rand: () => number = Math.random): string {
  for (const rule of rules) {
    const match = rule.pattern.exec(userInput);
    if (match !== null) {
      const captured = swapPronouns(match[1] ?? "");
      return pick(rule.responses, rand).replace("{0}", () => captured);
    }
  }
  // 理论上不可达：/.*/ 兜底规则总能匹配
  return "Please tell me more.";
}

// ---------------------------------------------------------------------------
// 演示模式：固定剧本 + 固定随机种子，输出可复现（README 中的输出即此模式）
// ---------------------------------------------------------------------------

const demoScript: readonly string[] = [
  "I am feeling sad today",
  "I need some help with my project",
  "Why don't you understand me?",
  "Why can't I sleep at night?",
  "My mother is not happy with my work",
  "My father always criticizes me",
  "It is a nice day today",
];

function runDemo(): void {
  const rand = mulberry32(42);
  console.log("Therapist: Hello! How can I help you today?");
  for (const userInput of demoScript) {
    console.log(`You: ${userInput}`);
    console.log(`Therapist: ${respond(userInput, rand)}`);
  }
  console.log("You: bye");
  console.log("Therapist: Goodbye. It was nice talking to you.");
}

// ---------------------------------------------------------------------------
// 交互模式：readline 聊天循环（与 Python 版主循环一致）
// ---------------------------------------------------------------------------

const exitWords: readonly string[] = ["quit", "exit", "bye"];

function chatLoop(): Promise<void> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout });
    console.log("Therapist: Hello! How can I help you today?");
    console.log("（输入 quit / exit / bye 结束对话）");
    rl.setPrompt("You: ");
    rl.prompt();
    rl.on("line", (line) => {
      const userInput = line.trim();
      if (exitWords.includes(userInput.toLowerCase())) {
        console.log("Therapist: Goodbye. It was nice talking to you.");
        rl.close();
      } else {
        console.log(`Therapist: ${respond(userInput)}`);
        rl.prompt();
      }
    });
    rl.on("close", () => resolve());
  });
}

async function main(): Promise<void> {
  if (process.argv.includes("--demo")) {
    runDemo();
  } else {
    await chatLoop();
  }
}

void main().catch((error: unknown) => {
  console.error(
    `Error: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
