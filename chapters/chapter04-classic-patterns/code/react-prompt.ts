/**
 * 第 4 章：经典提示词式 ReAct（对应原书 ReAct.py 的 TS 移植）
 *
 * 不依赖 function calling，完全通过提示词模板引导模型输出
 * "Thought / Action / Observation" 轨迹。理解它是理解一切
 * Agent 框架循环的基础——现代框架只是把这个循环换成了
 * function calling 协议（见同目录 react.ts）。
 *
 * 运行：npx tsx chapters/chapter04-classic-patterns/code/react-prompt.ts
 */
import {
  LlmClient,
  ToolRegistry,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import { searchTool } from "./search.js";

const REACT_PROMPT_TEMPLATE = `
请注意，你是一个有能力调用外部工具的智能助手。

可用工具如下：
{tools}

请严格按照以下格式进行回应：

Thought: 你的思考过程，用于分析问题、拆解任务和规划下一步行动。
Action: 你决定采取的行动，必须是以下格式之一：
- \`{{tool_name}}[{{tool_input}}]\`：调用一个可用工具。
- \`Finish[最终答案]\`：当你认为已经获得最终答案时。
- 当你收集到足够的信息，能够回答用户的最终问题时，你必须在\`Action:\`字段后使用 \`Finish[最终答案]\` 来输出最终答案。

现在，请开始解决以下问题：
Question: {question}
History: {history}
`;

interface ParsedOutput {
  thought: string | null;
  action: string | null;
}

export class PromptReActAgent {
  private readonly llm: LlmClient;
  private readonly tools: ToolRegistry;
  private readonly maxSteps: number;
  private history: string[] = [];

  constructor(llm: LlmClient, tools: ToolRegistry, maxSteps = 5) {
    this.llm = llm;
    this.tools = tools;
    this.maxSteps = maxSteps;
  }

  async run(question: string): Promise<string | null> {
    this.history = [];

    for (let step = 1; step <= this.maxSteps; step++) {
      console.log(`\n--- 第 ${step} 步 ---`);

      const toolsDesc = this.tools
        .list()
        .map((t) => `- ${t.name}: ${t.description}`)
        .join("\n");
      const historyStr = this.history.join("\n");
      const prompt = REACT_PROMPT_TEMPLATE.replace("{tools}", toolsDesc)
        .replace("{question}", question)
        .replace("{history}", historyStr);

      let responseText = "";
      process.stdout.write(`🧠 ${this.llm.config.model} 响应: `);
      await this.llm.chatStream(
        { messages: [{ role: "user", content: prompt }], temperature: 0 },
        (delta) => {
          process.stdout.write(delta);
          responseText += delta;
        },
      );
      process.stdout.write("\n");
      if (!responseText) {
        console.log("错误：LLM 未能返回有效响应。");
        break;
      }

      const { thought, action } = this.parseOutput(responseText);
      if (thought) console.log(`🤔 思考: ${thought}`);
      if (!action) {
        console.log("警告：未能解析出有效的 Action，流程终止。");
        break;
      }

      if (action.startsWith("Finish")) {
        const finalAnswer = this.parseActionInput(action);
        console.log(`🎉 最终答案: ${finalAnswer}`);
        return finalAnswer;
      }

      const parsed = this.parseAction(action);
      if (!parsed) {
        this.history.push("Observation: 无效的 Action 格式，请检查。");
        continue;
      }
      const [toolName, toolInput] = parsed;
      console.log(`🎬 行动: ${toolName}[${toolInput}]`);
      const observation = await this.tools.call(toolName, JSON.stringify({ query: toolInput }));
      console.log(`👀 观察: ${observation}`);
      this.history.push(`Action: ${action}`);
      this.history.push(`Observation: ${observation}`);
    }

    console.log("已达到最大步数，流程终止。");
    return null;
  }

  /** 解析模型输出中的 Thought 与 Action 字段 */
  private parseOutput(text: string): ParsedOutput {
    const thoughtMatch = /Thought:\s*([\s\S]*?)(?=\nAction:|$)/.exec(text);
    const actionMatch = /Action:\s*([\s\S]*?)$/.exec(text);
    return {
      thought: thoughtMatch?.[1]?.trim() ?? null,
      action: actionMatch?.[1]?.trim() ?? null,
    };
  }

  /** 解析 Action 字段：`ToolName[input]` */
  private parseAction(actionText: string): [string, string] | null {
    const match = /^(\w+)\[([\s\S]*)\]$/.exec(actionText.trim());
    return match ? [match[1]!, match[2]!] : null;
  }

  private parseActionInput(actionText: string): string {
    const match = /^\w+\[([\s\S]*)\]$/.exec(actionText.trim());
    return match?.[1] ?? "";
  }
}

async function main() {
  loadEnvFile();
  const llm = new LlmClient(configFromEnv());
  const tools = new ToolRegistry().register(searchTool);
  const agent = new PromptReActAgent(llm, tools);
  await agent.run("华为最新的手机是哪一款？它的主要卖点是什么？");
}

main().catch((err) => {
  console.error("运行失败：", err);
  process.exit(1);
});
