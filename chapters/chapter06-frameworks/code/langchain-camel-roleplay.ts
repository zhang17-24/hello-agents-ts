/**
 * 6.4 CAMEL 角色扮演：AI 心理学家 × AI 作家 共创《拖延症心理学》电子书
 *
 * 原书对应：code/chapter6/CAMEL/DigitalBookWriting.py（Python + camel 库）。
 * TS 生态没有 CAMEL 的官方移植，本示例用 LangChain.js（@langchain/openai +
 * @langchain/core）复刻 CAMEL 的两大核心机制：
 *   1. 角色扮演（Role-Playing）：AI 用户（作家）与 AI 助理（心理学家）
 *   2. 引导性提示（Inception Prompting）：在系统提示中注入
 *      「自身角色 / 协作者角色 / 共同目标 / 行为约束与完成标志」
 * 对话由 initChat() 自动开启，step() 驱动一轮完整交互，直至出现
 * <CAMEL_TASK_DONE> 或达到轮次上限。
 *
 * 运行：cd code && npm install && cp .env.example .env（填 key）
 *       npx tsx langchain-camel-roleplay.ts
 */
import { config } from "dotenv";
import { ChatOpenAI } from "@langchain/openai";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { PromptTemplate } from "@langchain/core/prompts";

config(); // 读取 .env

const TASK_PROMPT = `创作一本关于"拖延症心理学"的短篇电子书，目标读者是对心理学感兴趣的普通大众。
要求：
1. 内容科学严谨，基于实证研究
2. 语言通俗易懂，避免过多专业术语
3. 包含实用的改善建议和案例分析
4. 结构清晰，包含引言、核心章节和总结`;

/** 引导性提示模板：CAMEL 核心——把角色与协议注入系统消息 */
const INCEPTION_USER_TEMPLATE = PromptTemplate.fromTemplate(
  `你是{user_role}。你正在与一位{assistant_role}合作，共同完成任务：
"{task}"

行为约束：
1. 你是对话的推动者：一次只提出一个清晰、具体的指令（Instruction）
2. 不要替对方完成工作，只提出需求
3. 当任务全部完成时，只回复 <CAMEL_TASK_DONE>
请用中文回复。`,
);

const INCEPTION_ASSISTANT_TEMPLATE = PromptTemplate.fromTemplate(
  `你是{assistant_role}。你正在与一位{user_role}合作，共同完成任务：
"{task}"

行为约束：
1. 你是方案的执行者：严格按对方的指令给出专业内容（Solution）
2. 每轮回复以 "Next request." 结尾，引导对方提出下一条指令
3. 当你认为任务已全部完成时，在回复末尾输出 <CAMEL_TASK_DONE>
请用中文回复。`,
);

/** 渲染引导性提示（角色 / 协作者 / 目标 / 协议 → 系统消息） */
async function buildInceptionPrompts(options: {
  userRoleName: string;
  assistantRoleName: string;
  taskPrompt: string;
}): Promise<{ userSystem: string; assistantSystem: string }> {
  const values = {
    user_role: options.userRoleName,
    assistant_role: options.assistantRoleName,
    task: options.taskPrompt,
  };
  const [userSystem, assistantSystem] = await Promise.all([
    INCEPTION_USER_TEMPLATE.invoke(values),
    INCEPTION_ASSISTANT_TEMPLATE.invoke(values),
  ]);
  return { userSystem, assistantSystem };
}

/** CAMEL RolePlaying 会话的 TS 复刻 */
class CamelRolePlay {
  private readonly llm: ChatOpenAI;
  private readonly chatTurnLimit: number;
  private readonly userSystem: string;
  private readonly assistantSystem: string;

  constructor(
    llm: ChatOpenAI,
    options: {
      chatTurnLimit: number;
      userSystem: string;
      assistantSystem: string;
    },
  ) {
    this.llm = llm;
    this.chatTurnLimit = options.chatTurnLimit;
    this.userSystem = options.userSystem;
    this.assistantSystem = options.assistantSystem;
  }

  /** 由 AI 用户自动生成开场指令，无需人工编写开场白 */
  async initChat(): Promise<string> {
    const reply = await this.llm.invoke([
      new SystemMessage(this.userSystem),
      new HumanMessage("请根据共同任务，向你的协作者发出第一条工作指令。"),
    ]);
    return reply.content;
  }

  /** 驱动一轮完整对话：助理先回应，用户再给下一条指令 */
  async step(userMessage: string): Promise<{
    assistantReply: string;
    userReply: string;
  }> {
    const assistant = await this.llm.invoke([
      new SystemMessage(this.assistantSystem),
      new HumanMessage(userMessage),
    ]);
    const user = await this.llm.invoke([
      new SystemMessage(this.userSystem),
      new HumanMessage(assistant.content),
    ]);
    return { assistantReply: assistant.content, userReply: user.content };
  }

  get turnLimit(): number {
    return this.chatTurnLimit;
  }
}

async function main(): Promise<void> {
  const llm = new ChatOpenAI({
    modelName: process.env["LLM_MODEL_ID"] ?? "gpt-4o-mini",
    apiKey: process.env["LLM_API_KEY"],
    configuration: { baseURL: process.env["LLM_BASE_URL"] },
    temperature: 0.7,
  });

  console.log("协作任务:\n" + TASK_PROMPT + "\n");

  // 作家 = AI 用户（推动者/需求方），心理学家 = AI 助理（执行者/内容方）
  const { userSystem, assistantSystem } = await buildInceptionPrompts({
    userRoleName: "作家",
    assistantRoleName: "心理学家",
    taskPrompt: TASK_PROMPT,
  });
  const session = new CamelRolePlay(llm, {
    chatTurnLimit: 30,
    userSystem,
    assistantSystem,
  });

  let inputMsg = await session.initChat();
  let turn = 0;
  while (turn < session.turnLimit) {
    turn += 1;
    const { assistantReply, userReply } = await session.step(inputMsg);

    if (assistantReply.length === 0 || userReply.length === 0) break; // 防止提前终止

    console.log(`── 第 ${turn} 轮 ──────────────────────────────`);
    console.log(`作家 (AI User):\n${userReply}\n`);
    console.log(`心理学家 (AI Assistant):\n${assistantReply}\n`);

    if (
      userReply.includes("<CAMEL_TASK_DONE>") ||
      assistantReply.includes("<CAMEL_TASK_DONE>")
    ) {
      console.log("✅ 电子书创作完成！");
      break;
    }
    inputMsg = assistantReply; // 助理回复成为下一轮输入，环环相扣
  }
  console.log(`总共进行了 ${turn} 轮协作对话`);
}

main().catch((error: unknown) => {
  console.error("运行失败（请检查 .env 中的 LLM_API_KEY）：", error);
  process.exit(1);
});
