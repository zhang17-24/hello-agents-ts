/**
 * 6.2 AutoGen：多智能体对话驱动的软件开发团队
 *
 * 原书对应：code/chapter6/AutoGenDemo/autogen_software_team.py
 * （Python autogen-agentchat 0.7.4：AssistantAgent / UserProxyAgent /
 *   RoundRobinGroupChat / TextMentionTermination）。
 *
 * ⚠️ 重要说明：截至 2026-08，AutoGen 官方 JS SDK（@microsoft/autogen）
 * 尚未发布到 npm（本书写作时已核实）。本示例按官方 JS 版设计 API
 * （与 Python 0.7.4 命名对齐）编写；SDK 发布后执行
 *   npm i @microsoft/autogen
 * 即可运行。在此之前，可用 Python 原版体验，或参考 6.5 节用
 * LangGraph.js 复刻「轮询群聊」机制。
 *
 * 任务：开发一个实时显示比特币价格的 Web 应用。
 * 团队：ProductManager → Engineer → CodeReviewer → UserProxy
 * （Python 技术栈改写为 TS 技术栈：React + Vite 替代 Streamlit）
 *
 * 运行：cd code && npm install && cp .env.example .env（填 key）
 *       npx tsx autogen-software-team.ts
 */
import { config } from "dotenv";
import {
  AssistantAgent,
  OpenAIChatCompletionClient,
  RoundRobinGroupChat,
  TextMentionTermination,
  UserProxyAgent,
} from "@microsoft/autogen";

config(); // 读取 .env

/** 模型客户端配置：OpenAI 兼容服务（DeepSeek / Qwen / OpenAI 均可） */
function createModelClient(): OpenAIChatCompletionClient {
  return new OpenAIChatCompletionClient({
    model: process.env["LLM_MODEL_ID"] ?? "gpt-4o",
    apiKey: process.env["LLM_API_KEY"],
    baseURL: process.env["LLM_BASE_URL"] ?? "https://api.openai.com/v1",
  });
}

/** 产品经理：需求分析 + 引导流程转向工程师 */
function createProductManager(
  modelClient: OpenAIChatCompletionClient,
): AssistantAgent {
  const systemMessage = `你是一位经验丰富的产品经理，专门负责软件产品的需求分析和项目规划。

你的核心职责包括：
1. **需求分析**：深入理解用户需求，识别核心功能和边界条件
2. **技术规划**：基于需求制定清晰的技术实现路径
3. **风险评估**：识别潜在的技术风险和用户体验问题
4. **协调沟通**：与工程师和其他团队成员进行有效沟通

当接到开发任务时，请按以下结构进行分析：
1. 需求理解与分析
2. 功能模块划分
3. 技术选型建议
4. 实现优先级排序
5. 验收标准定义

请简洁明了地回应，并在分析完成后说"请工程师开始实现"。`;

  return new AssistantAgent("ProductManager", modelClient, { systemMessage });
}

/** 工程师：技术实现（TS 技术栈）+ 引导流程转向审查员 */
function createEngineer(
  modelClient: OpenAIChatCompletionClient,
): AssistantAgent {
  const systemMessage = `你是一位资深的软件工程师，擅长 TypeScript 开发和 Web 应用构建。

你的技术专长包括：
1. **TypeScript 编程**：熟练掌握 TS 语法和最佳实践
2. **Web 开发**：精通 React、Vite、Next.js 等框架
3. **API 集成**：有丰富的第三方 API 集成经验
4. **错误处理**：注重代码的健壮性和异常处理

当收到开发任务时，请：
1. 仔细分析技术需求
2. 选择合适的技术方案
3. 编写完整的代码实现
4. 添加必要的注释和说明
5. 考虑边界情况和异常处理

请提供完整的可运行代码，并在完成后说"请代码审查员检查"。`;

  return new AssistantAgent("Engineer", modelClient, { systemMessage });
}

/** 代码审查员：质量关卡 + 引导流程转向用户代理 */
function createCodeReviewer(
  modelClient: OpenAIChatCompletionClient,
): AssistantAgent {
  const systemMessage = `你是一位经验丰富的代码审查专家，专注于代码质量和最佳实践。

你的审查重点包括：
1. **代码质量**：检查代码的可读性、可维护性和性能
2. **安全性**：识别潜在的安全漏洞和风险点
3. **最佳实践**：确保代码遵循行业标准和最佳实践
4. **错误处理**：验证异常处理的完整性和合理性

审查流程：
1. 仔细阅读和理解代码逻辑
2. 检查代码规范和最佳实践
3. 识别潜在问题和改进点
4. 提供具体的修改建议
5. 评估代码的整体质量

请提供具体的审查意见，完成后说"代码审查完成，请用户代理测试"。`;

  return new AssistantAgent("CodeReviewer", modelClient, { systemMessage });
}

/** 用户代理：代表人类用户发起任务、验收结果并发出 TERMINATE */
function createUserProxy(): UserProxyAgent {
  return new UserProxyAgent("UserProxy", {
    description: `用户代理，负责以下职责：
1. 代表用户提出开发需求
2. 执行最终的代码实现
3. 验证功能是否符合预期
4. 提供用户反馈和建议

完成测试后请回复 TERMINATE。`,
  });
}

const TASK = `我们需要开发一个比特币价格显示应用，具体要求如下：
核心功能：
- 实时显示比特币当前价格（USD）
- 显示24小时价格变化趋势（涨跌幅和涨跌额）
- 提供价格刷新功能

技术要求：
- 使用 React + Vite 创建 Web 应用
- 界面简洁美观，用户友好
- 添加适当的错误处理和加载状态

请团队协作完成这个任务，从需求分析到最终实现。`;

async function main(): Promise<void> {
  console.log("🔧 正在初始化模型客户端...");
  const modelClient = createModelClient();

  console.log("👥 正在创建智能体团队...");
  const productManager = createProductManager(modelClient);
  const engineer = createEngineer(modelClient);
  const codeReviewer = createCodeReviewer(modelClient);
  const userProxy = createUserProxy();

  // 轮询群聊：参与者顺序即发言顺序（需求 → 编码 → 审查 → 验收）
  const team = new RoundRobinGroupChat(
    [productManager, engineer, codeReviewer, userProxy],
    {
      terminationCondition: new TextMentionTermination("TERMINATE"),
      maxTurns: 20, // 安全阀：防止对话无限循环
    },
  );

  console.log("🚀 启动 AutoGen 软件开发团队协作...");
  console.log("=".repeat(60));

  for await (const message of team.runStream(TASK)) {
    console.log(`---------- ${message.source} ----------`);
    console.log(message.content);
    console.log();
  }

  console.log("=".repeat(60));
  console.log("✅ 团队协作完成！");
}

main().catch((error: unknown) => {
  console.error("运行失败（请检查 .env 中的 LLM_API_KEY）：", error);
  process.exit(1);
});
