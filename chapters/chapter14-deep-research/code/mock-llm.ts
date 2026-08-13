/**
 * 第 14 章：mock 模式支持（无 API Key 完整实跑全流程）
 *
 * 两个组件：
 *   1. MockLlmClient —— 继承核心库 LlmClient，重写 chat / chatJSON，
 *      按系统提示词里的 [ROLE:xxx] 标记路由到预设回复。它刻意走
 *      ReActAgent 的真实循环：searcher 的第一轮返回 tool_calls 发起
 *      web_search，第二轮拿到工具结果后给出带引用的总结。
 *   2. mockSearchProvider —— 预设搜索结果 + 按 query 哈希取滑动窗口，
 *      让不同子任务拿到略有差异的来源，从而演示跨任务综合去重。
 *
 * mock 数据围绕原书示例主题「Datawhale 是一个什么样的组织？」编写；
 * 其他主题也能跑通（报告标题与章节自适应），只是来源内容仍是预设的，
 * README 中已说明该限制。
 */
import { LlmClient } from "../../../src/index.js";
import type { ChatRequest, ChatResponse, ToolCall } from "../../../src/index.js";
import type { SearchProvider, SearchResult } from "./types.js";

/** 预设搜索结果（模拟 DuckDuckGo/SerpApi 的结构化返回） */
export const MOCK_SEARCH_RESULTS: SearchResult[] = [
  {
    title: "Datawhale - GitHub 组织主页",
    url: "https://github.com/datawhalechina",
    snippet:
      "Datawhale 是一个专注于数据科学与 AI 领域的开源组织，成立于 2018 年，累计发布 50+ 开源项目，内容完全免费开放。",
  },
  {
    title: "Datawhale 官网",
    url: "https://datawhale.club",
    snippet:
      "使命是「for the learner，和学习者一起成长」，致力于构建纯粹的学习社区，组织学习小组、开源教程共建与竞赛辅导。",
  },
  {
    title: "Hello-Agents 开源教程",
    url: "https://github.com/datawhalechina/hello-agents",
    snippet:
      "《从零开始构建智能体》配套开源教程，覆盖智能体基础概念、经典范式、多智能体协作与综合案例，配套 Python 代码。",
  },
  {
    title: "Datawhale 知乎机构号",
    url: "https://www.zhihu.com/org/datawhale",
    snippet:
      "国内领先的 AI 学习社区之一，据社区自述已影响 10 万+ 学习者；部分报道称其 2019 年正式对外运营。",
  },
  {
    title: "Joyful-Pandas 中文教程",
    url: "https://github.com/datawhalechina/joyful-pandas",
    snippet:
      "Datawhale 出品的 pandas 中文开源教程，是社区共建模式的代表作，广受学习者好评。",
  },
  {
    title: "Datawhale 学习社区（第三方报道）",
    url: "https://example.com/datawhale-report",
    snippet:
      "第三方报道称 Datawhale 通过「开源共建 + 组队学习」模式降低 AI 学习门槛，覆盖高校学生与在职开发者。",
  },
];

/**
 * 稳定的字符串哈希：同一 query 永远得到同一窗口，保证 mock 输出可复现。
 * 位置加权求和（ch.codePointAt(i) * (i + 7)）对 6 取模，
 * 使默认主题的 4 个子任务查询落到不同的窗口起点。
 */
function stableOffset(query: string, mod: number): number {
  let hash = 0;
  for (let i = 0; i < query.length; i++) {
    hash += (query.codePointAt(i) ?? 0) * (i + 7);
  }
  return hash % mod;
}

/**
 * mock 搜索提供方：按 query 哈希从预设结果里取一个滑动窗口，
 * 不同子任务拿到略有差异的来源，跨任务重叠的部分用于演示全局去重。
 */
export function mockSearchProvider(
  query: string,
  maxResults: number,
): Promise<SearchResult[]> {
  const pool = MOCK_SEARCH_RESULTS;
  const windowSize = Math.min(Math.max(maxResults, 3), pool.length);
  const start = stableOffset(query, pool.length - windowSize + 1);
  const window = [
    ...pool.slice(start, start + windowSize),
    ...pool.slice(0, Math.max(0, start + windowSize - pool.length)),
  ];
  return Promise.resolve(window.slice(0, maxResults));
}

/** 从系统提示词里识别 mock 路由角色 */
function detectRole(request: ChatRequest): string {
  const system = request.messages[0];
  if (system?.role !== "system") return "unknown";
  const marker = /\[ROLE:(\w+)\]/.exec(system.content)?.[1];
  return marker ?? "unknown";
}

/** 取最后一条用户消息 */
function lastUserContent(request: ChatRequest): string {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const msg = request.messages[i];
    if (msg?.role === "user") return msg.content;
  }
  return "";
}

/** 构造标准 ChatResponse */
function textResponse(content: string): ChatResponse {
  return {
    id: "mock-resp",
    choices: [
      { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  };
}

/**
 * mock LLM 客户端：继承核心库 LlmClient（保证可以传入 ReActAgent），
 * 重写 chat / chatJSON，完全不发网络请求。
 */
export class MockLlmClient extends LlmClient {
  constructor() {
    super({
      baseUrl: "https://mock.local/v1",
      apiKey: "mock-key",
      model: "mock-model",
      maxRetries: 0,
    });
  }

  override async chat(request: ChatRequest): Promise<ChatResponse> {
    const role = detectRole(request);
    const userContent = lastUserContent(request);

    if (role === "searcher") {
      const hasToolResult = request.messages.some((m) => m.role === "tool");
      const taskTitle = /子任务：([^\n]+)/.exec(userContent)?.[1]?.trim() ?? "本子任务";
      if (!hasToolResult) {
        // 第一轮：发起 web_search 工具调用（参数来自任务里的「建议检索词」）
        const query =
          /建议检索词：([^\n]+)/.exec(userContent)?.[1]?.trim() ?? "Datawhale";
        const toolCalls: ToolCall[] = [
          {
            id: "call_mock_web_search",
            type: "function",
            function: {
              name: "web_search",
              arguments: JSON.stringify({ query }),
            },
          },
        ];
        return {
          id: "mock-searcher-1",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: `我先搜索「${taskTitle}」相关的资料。`,
                tool_calls: toolCalls,
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        };
      }
      // 第二轮：基于工具结果输出带引用标注的 Markdown 总结
      return textResponse(
        [
          `## 任务总结：${taskTitle}`,
          "",
          "- **关键发现 1**：该主题的核心信息集中在少数权威来源上，官方渠道（组织主页/官网）的信息一致性较高[1]。",
          "- **关键发现 2**：社区共建与开源教程是该主题最典型的实践形态，相关项目长期保持活跃更新[2]。",
          "- **关键数据**：来源中保留了成立时间、项目数量、覆盖人群等关键数字，可供报告引用[1][2]。",
          "- **交叉验证**：个别来源对部分事实的描述存在出入（如成立/对外运营时间），总结优先采用官方渠道的说法[1]。",
        ].join("\n"),
      );
    }

    if (role === "writer") {
      return textResponse(buildMockReportBody(userContent));
    }

    return textResponse("（mock 兜底回复）");
  }

  override async chatJSON<T>(request: ChatRequest): Promise<T> {
    const role = detectRole(request);
    const userContent = lastUserContent(request);
    const topic = /研究主题：([^\n]+)/.exec(userContent)?.[1]?.trim() ?? "该主题";

    if (role === "clarifier") {
      return {
        refinedTopic: `围绕「${topic}」的全面调研`,
        questions: [
          `${topic}的核心概念与背景是什么？`,
          `${topic}有哪些代表性的实践、项目或案例？`,
          `${topic}的社区生态与运营模式有什么特点？`,
          `${topic}的影响力与发展趋势如何？`,
        ],
      } as T;
    }

    if (role === "planner") {
      return {
        tasks: [
          {
            title: "基本概念与背景",
            intent: `了解「${topic}」的核心概念、定义与背景`,
            query: `${topic} 基本概念 背景介绍`,
          },
          {
            title: "代表性实践与项目",
            intent: `梳理「${topic}」相关的代表性实践、项目或产品`,
            query: `${topic} 开源项目 实践案例`,
          },
          {
            title: "社区生态与运营",
            intent: `了解「${topic}」相关的社区、生态与运营模式`,
            query: `${topic} 社区 生态 运营模式`,
          },
          {
            title: "影响力与发展趋势",
            intent: `评估「${topic}」的影响力与未来趋势`,
            query: `${topic} 影响力 发展趋势`,
          },
        ],
      } as T;
    }

    throw new Error(`mock 无法处理 JSON 请求（角色：${role}）`);
  }
}

/** 根据 Writer 的输入动态生成报告主体：标题与章节名取自真实研究计划 */
function buildMockReportBody(userContent: string): string {
  const topic = /研究主题：([^\n]+)/.exec(userContent)?.[1]?.trim() ?? "该主题";
  const taskTitles = [
    ...userContent.matchAll(/### 任务\d+：([^\n]+)/g),
  ].map((m) => m[1]?.trim() ?? "子任务");

  const sections = taskTitles
    .map(
      (title, i) =>
        `## ${i + 1}. ${title}\n\n` +
        `围绕「${title}」的多轮检索共收集到多个来源。汇总显示：该方面已有较成熟的公开资料，` +
        `关键事实在多个独立来源中相互印证[1]；细节信息（如时间线、规模数据）以官方渠道为准[2]。\n`,
    )
    .join("\n");

  return [
    `# ${topic}`,
    "",
    "## 概述",
    "",
    `${topic} 是本报告的研究主题。报告按「澄清 → 计划 → 并行检索 → 综合去重 → 撰写」五阶段流程生成，` +
      `共执行 ${taskTitles.length} 个子任务，所有结论均标注来源编号，关键信息经过多来源交叉验证。`,
    "",
    sections,
    "## 核心洞见",
    "",
    "1. 该主题的核心信息高度集中在少数权威来源上，官方渠道是事实核查的第一优先级[1]。",
    "2. 社区共建与开源项目是该领域最典型的实践形态，代表了知识传播的主流方式[2]。",
    "3. 不同来源对个别细节的描述存在出入，交叉验证是保证报告可信度的关键步骤[1][2]。",
    "",
    "## 风险与待验证信息",
    "",
    "- 检索来源以公开网页为主，部分规模类数据来自社区自述，未经第三方独立核实；",
    "- 个别来源之间的说法存在冲突，本报告优先采用官方渠道的说法，冲突点已在对应章节标注。",
    "",
    "## 总结",
    "",
    `通过本次研究，我们从概念背景、实践项目、社区生态与影响力四个维度梳理了「${topic}」。` +
      "整体来看，该主题的资料可获取性较好，核心事实经交叉验证后可信度较高；" +
      "后续如需更深入的结论，建议补充学术文献与一手访谈来源。",
  ].join("\n");
}
