/**
 * 第 1 章：Thought-Action-Observation 循环演示（mock 版，无需 API key）
 *
 * 对应原书 1.3 节「5 分钟实现第一个智能体」的智能旅行助手：
 * 把原书 FirstAgentTest.py 的主循环移植为 TS。为了不依赖 API key 与
 * 外部网络（原书用 Tavily 搜索 API 与 wttr.in 天气服务），这里用
 * 「脚本化」的假 LLM（拦截 globalThis.fetch）与预设数据的工具代替
 * 真实服务——因此输出完全确定，可离线运行、可验证。
 *
 * 把 installMockLlm() 换成 loadEnvFile() + configFromEnv()，其余代码
 * 即可原样驱动真实模型（完整真实版见第 4 章 react-prompt.ts）。
 *
 * 运行：npx tsx chapters/chapter01-first-agent/code/agent-loop-mock.ts
 */
import { LlmClient } from "../../../src/index.js";

// ---------- 1. 指令模板（提示工程：智能体的「说明书」） ----------

const AGENT_SYSTEM_PROMPT = `
你是一个智能旅行助手。你的任务是分析用户的请求，并使用可用工具一步步地解决问题。

# 可用工具:
- \`get_weather(city: str)\`: 查询指定城市的实时天气。
- \`get_attraction(city: str, weather: str)\`: 根据城市和天气搜索推荐的旅游景点。

# 输出格式要求:
你的每次回复必须严格遵循以下格式，包含一对 Thought 和 Action：

Thought: [你的思考过程和下一步计划]
Action: [你要执行的具体行动]

Action 的格式必须是以下之一：
1. 调用工具：function_name(arg_name="arg_value")
2. 结束任务：Finish[最终答案]

# 重要提示:
- 每次只输出一对 Thought-Action
- 当收集到足够信息可以回答用户问题时，必须使用 Action: Finish[最终答案] 格式结束

请开始吧！
`;

// ---------- 2. 工具：智能体的「手和脚」 ----------

/** 查询天气（mock：原书调用免费服务 wttr.in，请求 ?format=j1 并解析 JSON） */
function getWeather(city: string): string {
  return `${city}当前天气：Sunny，气温26摄氏度`;
}

/** 推荐景点（mock：原书调用 Tavily 搜索 API，需要 TAVILY_API_KEY） */
function getAttraction(city: string, weather: string): string {
  return (
    `${city}在${weather}天气下最值得去的旅游景点是颐和园，因其美丽的湖景和古建筑。` +
    "另一个推荐是长城，因其壮观的景观和历史意义。"
  );
}

/** 工具表：工具名 → 执行函数。原书用 dict 存函数指针，TS 用 Record 等价。 */
const availableTools: Record<string, (args: Record<string, string>) => string> = {
  get_weather: (args) => getWeather(args.city ?? ""),
  get_attraction: (args) => getAttraction(args.city ?? "", args.weather ?? ""),
};

// ---------- 3. 脚本化假 LLM：拦截 fetch，按脚本逐轮返回 ----------

/** 脚本：模拟模型三轮输出（与原书 1.3.4 节运行案例一致） */
const SCRIPTED_RESPONSES: string[] = [
  `Thought: 首先需要获取北京今天的天气情况，之后再根据天气情况来推荐旅游景点。
Action: get_weather(city="北京")`,
  `Thought: 现在已经知道了北京今天的天气是晴朗且温度适中，接下来可以基于这个信息来推荐一个适合的旅游景点了。
Action: get_attraction(city="北京", weather="Sunny")`,
  `Thought: 已经获得了两个适合晴天游览的景点建议，现在可以根据这些信息给用户提供满意的答复。
Action: Finish[今天北京的天气是晴朗的，气温26摄氏度，非常适合外出游玩。我推荐您去颐和园欣赏美丽的湖景和古建筑，或者前往长城体验其壮观的景观和深厚的历史意义。希望您有一个愉快的旅行！]`,
];

let scriptIndex = 0;

/**
 * 把 globalThis.fetch 换成脚本化响应，让 LlmClient 无需网络即可工作。
 * 真实运行时删除本函数调用，改用 loadEnvFile() + configFromEnv()。
 */
function installMockLlm(): void {
  const mockFetch: typeof fetch = async (_input, init) => {
    // 从请求体取出 LLM 收到的消息，展示「历史如何逐轮累积」这一关键机制
    let messages: Array<{ role: string; content: string }> = [];
    try {
      const bodyText = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(bodyText) as {
        messages?: Array<{ role: string; content: string }>;
      };
      messages = body.messages ?? [];
    } catch {
      // 请求体解析失败时忽略，演示流程不受影响
    }
    const userMsg = messages.find((m) => m.role === "user");
    const historyLines =
      userMsg?.content.split("\n").filter((line) => line.trim() !== "").length ?? 0;
    console.log(`[mock LLM] 第 ${scriptIndex + 1} 次调用：收到用户消息 ${historyLines} 行（历史在逐轮累积）`);

    const content = SCRIPTED_RESPONSES[scriptIndex] ?? "";
    scriptIndex += 1;
    return new Response(
      JSON.stringify({
        id: `chatcmpl-mock-${scriptIndex}`,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  globalThis.fetch = mockFetch;
}

// ---------- 4. 解析模型输出：Thought / Action ----------

interface ParsedOutput {
  thought: string;
  action: string;
}

/**
 * 解析模型输出。原书用正则截断多余的 Thought-Action 对，
 * 这里简化为「只取第一对 Thought/Action」，效果相同。
 */
function parseOutput(text: string): ParsedOutput | null {
  const thought = /Thought:\s*([\s\S]*?)(?=\n\s*Action:|$)/.exec(text)?.[1]?.trim();
  const action = /Action:\s*([\s\S]*)$/.exec(text)?.[1]?.trim();
  if (!thought || !action) return null;
  return { thought, action };
}

/** 解析工具调用：get_weather(city="北京") → { toolName, args } */
function parseToolCall(
  action: string,
): { toolName: string; args: Record<string, string> } | null {
  const toolName = /^(\w+)\(/.exec(action)?.[1];
  const argsStr = /\((.*)\)$/.exec(action)?.[1] ?? "";
  if (!toolName) return null;

  const args: Record<string, string> = {};
  for (const m of argsStr.matchAll(/(\w+)="([^"]*)"/g)) {
    const key = m[1];
    const value = m[2];
    if (key !== undefined && value !== undefined) args[key] = value;
  }
  return { toolName, args };
}

// ---------- 5. 主循环：感知 → 思考 → 行动 → 观察 ----------

/** 最大循环次数，防止模型反复调用工具导致死循环 */
const MAX_STEPS = 5;

async function main() {
  installMockLlm(); // ← 演示用。换成 loadEnvFile() + configFromEnv() 即为真实版
  const llm = new LlmClient({
    baseUrl: "https://mock.local/v1", // 假地址：fetch 已被拦截，不会真的发出请求
    apiKey: "mock-key",
    model: "mock-model",
  });

  // --- 初始化 ---
  const userPrompt =
    "你好，请帮我查询一下今天北京的天气，然后根据天气推荐一个合适的旅游景点。";
  const promptHistory: string[] = [`用户请求: ${userPrompt}`];

  console.log(`用户输入: ${userPrompt}\n${"=".repeat(40)}`);

  // --- 运行主循环 ---
  for (let step = 1; step <= MAX_STEPS; step++) {
    console.log(`--- 循环 ${step} ---\n`);

    // 1. 构建 Prompt：历史记录拼成一段完整文本
    const fullPrompt = promptHistory.join("\n");

    // 2. 调用 LLM 进行思考（假 LLM 按脚本返回）
    const res = await llm.chat({
      messages: [
        { role: "system", content: AGENT_SYSTEM_PROMPT },
        { role: "user", content: fullPrompt },
      ],
    });
    const llmOutput = res.choices[0]?.message.content ?? "";
    console.log(`模型输出:\n${llmOutput}\n`);
    promptHistory.push(llmOutput);

    // 3. 解析并执行行动
    const parsed = parseOutput(llmOutput);
    if (!parsed) {
      const observationStr =
        "Observation: 错误: 未能解析到 Action 字段。请确保你的回复严格遵循 'Thought: ... Action: ...' 的格式。";
      console.log(`${observationStr}\n${"=".repeat(40)}`);
      promptHistory.push(observationStr);
      continue;
    }
    const { action } = parsed;

    // 3a. Finish：任务完成，输出最终答案
    if (action.startsWith("Finish")) {
      const finalAnswer = /^Finish\[([\s\S]*)\]$/.exec(action)?.[1] ?? "";
      console.log(`任务完成，最终答案: ${finalAnswer}`);
      break;
    }

    // 3b. 工具调用：解析工具名与参数，执行并记录观察结果
    const toolCall = parseToolCall(action);
    if (!toolCall) {
      const observationStr = `Observation: 错误: 无法解析 Action '${action}' 的调用格式。`;
      console.log(`${observationStr}\n${"=".repeat(40)}`);
      promptHistory.push(observationStr);
      continue;
    }
    const { toolName, args } = toolCall;
    const tool = availableTools[toolName];
    const observation = tool ? tool(args) : `错误：未定义的工具 '${toolName}'`;

    // 4. 记录观察结果：作为下一轮循环的输入
    const observationStr = `Observation: ${observation}`;
    console.log(`${observationStr}\n${"=".repeat(40)}`);
    promptHistory.push(observationStr);
  }
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
