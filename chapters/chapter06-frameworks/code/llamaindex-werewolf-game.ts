/**
 * 6.3 AgentScope 替代：LlamaIndex.TS 事件驱动工作流 × 三国狼人杀（简化版）
 *
 * 原书对应：code/chapter6/AgentScopeDemo/（Python + AgentScope MsgHub）。
 * TS 生态没有 AgentScope 的官方移植。本示例用 LlamaIndex 生态的
 * @llamaindex/workflow-core（事件驱动工作流引擎）+ @llamaindex/openai，
 * 复刻原书案例的四个教学要点：
 *   1. 消息/事件驱动代替中心化状态机：游戏阶段 = 事件 → 处理器 → 下一事件
 *   2. 结构化输出（zod）自动约束游戏规则
 *   3. 提示词工程融合「游戏角色」与「三国人格」双重身份
 *   4. 容错：单个智能体失败不中断游戏（safeParse 失败走默认值）
 *
 * 简化说明（相对原书）：4 名玩家（孙权/周瑜为狼人，曹操为预言家，
 * 张飞为村民）、1 轮游戏、无女巫；狼人协商改为各自独立决策取先手。
 *
 * 运行：cd code && npm install && cp .env.example .env（填 key）
 *       npx tsx llamaindex-werewolf-game.ts
 */
import { config } from "dotenv";
import { OpenAI } from "@llamaindex/openai";
import {
  createWorkflow,
  workflowEvent,
  type WorkflowEventData,
} from "@llamaindex/workflow-core";
import { z, type ZodType } from "zod";

config(); // 读取 .env

/* ============================================================
 * 0. 结构化输出模型：用 zod 约束智能体行为（游戏规则的代码化）
 * ============================================================ */
const KillDecisionSchema = z.object({
  target: z.string(),
  reason: z.string(),
});
type KillDecision = z.infer<typeof KillDecisionSchema>;

const SeerCheckSchema = z.object({
  target: z.string(),
});
type SeerCheck = z.infer<typeof SeerCheckSchema>;

const VoteSchema = z.object({
  target: z.string(),
});
type Vote = z.infer<typeof VoteSchema>;

/** 从 LLM 文本中解析 JSON 并校验；失败返回默认值（容错机制） */
function parseJson<T>(text: string, schema: ZodType<T>, fallback: T): T {
  try {
    const json = JSON.parse(text) as unknown;
    const result = schema.safeParse(json);
    return result.success ? result.data : fallback;
  } catch {
    return fallback;
  }
}

/* ============================================================
 * 1. 游戏状态与事件：事件驱动的工作流，无中心化状态机
 * ============================================================ */
type Role = "狼人" | "预言家" | "村民";
interface Player {
  name: string;
  role: Role;
}

const players: Player[] = [
  { name: "孙权", role: "狼人" },
  { name: "周瑜", role: "狼人" },
  { name: "曹操", role: "预言家" },
  { name: "张飞", role: "村民" },
];

const startEvent = workflowEvent<{ task: string }>();
const nightEvent = workflowEvent<{ alive: Player[] }>();
const dayEvent = workflowEvent<{
  alive: Player[];
  killTarget: string;
  seerResult: string;
}>();
const gameOverEvent = workflowEvent<{ winner: string; log: string }>();

const aliveNames = (alive: Player[]): string =>
  alive.map((p) => p.name).join("、");

/** 三国人格 + 游戏角色的双重身份提示词 */
function rolePrompt(player: Player): string {
  const base = `你是${player.name}，在这场三国狼人杀游戏中扮演${player.role}。
重要规则：
1. 你只能通过对话和推理参与游戏，不要调用任何外部工具
2. 以${player.name}的历史人格特点说话和行动
3. 你回复的最后一句话必须是一个 JSON 对象，格式由主持人指定`;

  if (player.role === "狼人") {
    return (
      base +
      `\n角色特点：
- 你属于狼人阵营，目标是消灭所有好人
- 夜晚要选择击杀目标；白天要隐藏身份、误导好人`
    );
  }
  if (player.role === "预言家") {
    return (
      base +
      `\n角色特点：
- 你是好人阵营的预言家，每晚可以查验一名玩家的身份
- 白天要引导好人找出狼人，但也要保护自己`
    );
  }
  return (
    base +
    `\n角色特点：
- 你是好人阵营的普通村民，只能依靠推理和发言找出狼人
- 要仔细观察每个人的言行，投票时做出判断`
  );
}

/* ============================================================
 * 2. LLM 调用：结构化输出（要求最后一行输出 JSON，再用 zod 校验）
 * ============================================================ */
async function askJson<T>(
  llm: OpenAI,
  player: Player,
  instruction: string,
  schema: ZodType<T>,
  fallback: T,
): Promise<T> {
  try {
    const response = await llm.chat({
      messages: [
        { role: "system", content: rolePrompt(player) },
        { role: "user", content: instruction },
      ],
    });
    console.log(`【${player.name}】${response.message.content}\n`);
    return parseJson(response.message.content, schema, fallback);
  } catch (error) {
    console.error(`⚠️ ${player.name} 出错: ${String(error)}，使用默认响应`);
    return fallback;
  }
}

/* ============================================================
 * 3. 工作流：事件 → 处理器 → 下一事件（对应原书 MsgHub 的频道切换）
 * ============================================================ */
function buildGame(llm: OpenAI) {
  const workflow = createWorkflow();

  // 夜晚：狼人击杀 → 预言家查验 → 进入白天
  workflow.handle([startEvent], async (_ctx, ev) => {
    console.log(`🎮 三国狼人杀开始！参与者：${aliveNames(players)}`);
    return nightEvent.with({ alive: players });
  });

  workflow.handle([nightEvent], async (_ctx, ev) => {
    const alive = ev.data.alive;
    console.log(`🌙 夜幕降临。存活玩家：${aliveNames(alive)}`);

    // 狼人各自决策，取第一个有效决策为击杀目标（简化版协商）
    const wolves = alive.filter((p) => p.role === "狼人");
    let killTarget: string | undefined;
    for (const wolf of wolves) {
      const decision = await askJson(
        llm,
        wolf,
        `请选择今晚的击杀目标（不能是狼人）。最后一行输出 JSON：` +
          `{"target":"玩家姓名","reason":"理由"}。存活玩家：${aliveNames(alive)}`,
        KillDecisionSchema,
        { target: "", reason: "默认" },
      );
      if (decision.target !== "") {
        killTarget = decision.target;
        console.log(`🐺 狼人决定击杀：${killTarget}`);
        break;
      }
    }
    if (killTarget === undefined) {
      killTarget = alive[0]?.name ?? "无";
    }

    // 预言家查验
    let seerResult = "今晚没有预言家行动";
    const seer = alive.find((p) => p.role === "预言家");
    if (seer !== undefined) {
      const check = await askJson(
        llm,
        seer,
        `请选择要查验的玩家。最后一行输出 JSON：{"target":"玩家姓名"}。` +
          `存活玩家：${aliveNames(alive)}`,
        SeerCheckSchema,
        { target: "" },
      );
      const checked = players.find((p) => p.name === check.target);
      seerResult =
        checked === undefined
          ? "查验失败"
          : `查验结果：${checked.name} 是${checked.role}`;
      console.log(`🔮 ${seerResult}`);
    }

    return dayEvent.with({ alive, killTarget, seerResult });
  });

  // 白天：全员发言 → 投票 → 结算
  workflow.handle([dayEvent], async (_ctx, ev) => {
    const { alive, killTarget, seerResult } = ev.data;
    console.log(`☀️ 天亮了。昨晚 ${killTarget} 被狼人击杀。${seerResult}`);
    const survivors = alive.filter((p) => p.name !== killTarget);
    if (survivors.length === 0) {
      return gameOverEvent.with({ winner: "狼人阵营", log: "好人全灭" });
    }

    // 每人一段带人格的发言
    for (const player of survivors) {
      await askJson(
        llm,
        player,
        `白天讨论：请分析局势并表达观点。最后一行输出 JSON：{"target":"你怀疑的玩家姓名"}`,
        VoteSchema,
        { target: "" },
      );
    }

    // 投票：票数最多者出局
    const votes = new Map<string, number>();
    for (const player of survivors) {
      const vote = await askJson(
        llm,
        player,
        `请投票选择要淘汰的玩家。最后一行输出 JSON：{"target":"玩家姓名"}。` +
          `存活玩家：${aliveNames(survivors)}`,
        VoteSchema,
        { target: "" },
      );
      if (vote.target !== "") {
        votes.set(vote.target, (votes.get(vote.target) ?? 0) + 1);
      }
    }
    let eliminated = "";
    let maxVotes = 0;
    for (const [name, count] of votes) {
      if (count > maxVotes) {
        maxVotes = count;
        eliminated = name;
      }
    }
    console.log(`🗳️ 投票结果：${eliminated} 被淘汰（${maxVotes} 票）`);

    // 结算：狼人全灭则好人胜，否则狼人胜（简化规则）
    const wolvesLeft = survivors.filter(
      (p) => p.role === "狼人" && p.name !== eliminated,
    ).length;
    const winner = wolvesLeft === 0 ? "好人阵营" : "狼人阵营";
    return gameOverEvent.with({ winner, log: `${eliminated} 出局` });
  });

  return workflow;
}

/** 运行工作流：注册终止事件监听后，从 startEvent 开始驱动 */
async function runGame(llm: OpenAI): Promise<string> {
  const workflow = buildGame(llm);
  const context = workflow.createContext();

  const result = new Promise<string>((resolve) => {
    context.stream.on(gameOverEvent, (ev: WorkflowEventData<{ winner: string }>) => {
      resolve(ev.data.winner);
    });
  });

  context.sendEvent(startEvent.with({ task: "开始三国狼人杀" }));
  return result;
}

async function main(): Promise<void> {
  const llm = new OpenAI({
    model: process.env["LLM_MODEL_ID"] ?? "gpt-4o-mini",
    apiKey: process.env["LLM_API_KEY"],
    baseURL: process.env["LLM_BASE_URL"],
  });
  const winner = await runGame(llm);
  console.log(`\n🏆 游戏结束，${winner}获胜！`);
}

main().catch((error: unknown) => {
  console.error("运行失败（请检查 .env 中的 LLM_API_KEY）：", error);
  process.exit(1);
});
