/**
 * 第 9 章：TerminalTool —— 终端命令执行工具（对应原书 hello_agents/tools/builtin/terminal_tool.py）
 *
 * 实现 9.2.2 节的"即时（Just-in-time, JIT）上下文"理念：智能体不需要
 * 预先加载所有文件，而是通过安全命令按需探索文件系统——查看日志、
 * 分析代码库结构、检索配置文件。
 *
 * 四层安全机制（与原书一致）：
 * 1. 命令白名单：只允许只读类命令（ls/cat/head/tail/find/grep/wc 等），
 *    危险命令（rm/mv/curl...）直接被拒；并额外拦截 ; && || ` $() > 等
 *    命令串联与重定向符号；
 * 2. 工作目录沙箱：只能访问 workspace 及其子目录，绝对路径与 `..`
 *    逃逸被拦截（cd 可以在沙箱内导航，越界即拒绝）；
 * 3. 超时控制：每个命令有执行时间上限；
 * 4. 输出大小限制：超限输出截断并打标记。
 *
 * 与原书的差异：Python 用 subprocess.run，TS 用 node:child_process 的
 * exec（带 cwd/timeout）；管道命令（|）逐段校验白名单，比原书更严。
 *
 * 纯本地、零依赖、无需 API key。运行：
 *   npx tsx chapters/chapter09-context-engineering/code/terminal-tool.ts
 */
import { exec } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tool } from "../../../src/index.js";

/** 命令白名单（对应原书 ALLOWED_COMMANDS，教学版只读命令） */
export const ALLOWED_COMMANDS = new Set([
  // 文件列表与信息
  "ls", "dir", "tree",
  // 文件内容查看
  "cat", "head", "tail", "less", "more",
  // 文件搜索
  "find", "grep", "egrep", "fgrep",
  // 文本处理
  "wc", "sort", "uniq", "cut", "awk", "sed",
  // 目录操作
  "pwd",
  // 文件信息
  "file", "stat", "du", "df",
  // 其他
  "echo", "which", "whereis",
]);

/** TerminalTool 配置 */
export interface TerminalToolOptions {
  /** 沙箱工作目录（绝对路径），所有命令只能在此目录内执行 */
  workspace: string;
  /** 命令超时（毫秒），默认 30s */
  timeoutMs?: number;
  /** 输出大小上限（字节），默认 64KB，超限截断 */
  maxOutputBytes?: number;
  /** 是否允许 cd 在沙箱内导航，默认 true */
  allowCd?: boolean;
}

/**
 * 把命令行拆成管道段（在引号外的 | 处切分）。
 * 这样 grep 'TODO\|FIXME' 这类带引号的管道符不会被误切。
 */
function splitPipeline(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === "|") {
      segments.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  segments.push(current.trim());
  return segments;
}

/** 提取命令的第一个词（基础命令名），忽略选项参数（如 `-n 5`） */
function baseCommand(segment: string): string {
  const trimmed = segment.trim();
  if (trimmed === "") return "";
  const first = trimmed.split(/\s+/, 1)[0] ?? "";
  // 支持 `command arg`，参数以 - 开头的选项不属于命令名
  return first;
}

/**
 * TerminalTool：带四层安全机制的终端命令执行工具。
 * 状态化：cd 会改变 currentDir（仅限沙箱内）。
 */
export class TerminalTool {
  private readonly workspace: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly allowCd: boolean;
  private currentDir: string;

  constructor(options: TerminalToolOptions) {
    this.workspace = path.resolve(options.workspace);
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 64 * 1024;
    this.allowCd = options.allowCd ?? true;
    this.currentDir = this.workspace;
  }

  /** 当前工作目录（沙箱内） */
  get cwd(): string {
    return this.currentDir;
  }

  /** 判断路径是否在沙箱内 */
  private isInsideWorkspace(target: string): boolean {
    const resolved = path.resolve(target);
    return resolved === this.workspace || resolved.startsWith(this.workspace + path.sep);
  }

  /**
   * 执行命令（核心入口）。永不抛异常——错误以字符串返回，
   * 让 Agent 看到拒绝原因后可以换一种方式继续。
   */
  async run(command: string): Promise<string> {
    const trimmed = command.trim();
    if (trimmed === "") return "❌ 命令为空";

    // ── 第一层：危险模式拦截（串联/重定向/命令替换/路径逃逸） ──
    if (/[;&]/.test(trimmed) || trimmed.includes("&&") || trimmed.includes("||")) {
      return "❌ 已拦截：命令中包含 ; 或 && / || 串联符号，一次只能执行一条命令（管道 | 除外）";
    }
    if (/`|\$\(/.test(trimmed)) {
      return "❌ 已拦截：命令中包含反引号或 $(...) 命令替换";
    }
    if (trimmed.includes(">")) {
      return "❌ 已拦截：命令中包含输出重定向 >，TerminalTool 只允许只读操作";
    }
    // cd 特殊处理（允许沙箱内导航，越界即拒绝），其余命令继续走安全检查
    const base = baseCommand(trimmed);
    if (base === "cd") return this.handleCd(trimmed);

    // ── 第二层：命令白名单（逐管道段校验） ──
    const segments = splitPipeline(trimmed);
    for (const segment of segments) {
      const cmd = baseCommand(segment);
      if (cmd === "") return "❌ 管道中存在空命令段";
      if (!ALLOWED_COMMANDS.has(cmd)) {
        const allowed = [...ALLOWED_COMMANDS].sort().join(", ");
        return `❌ 不允许的命令：${cmd}\n允许的命令：${allowed}`;
      }
    }

    // ── 路径沙箱：拦截 .. 逃逸与工作目录外的绝对路径 ──
    if (/(^|\s)\.\.($|\s|\/)/.test(trimmed)) {
      return "❌ 已拦截：命令中包含 ..，不允许访问工作目录外的路径";
    }
    if (/(^|\s)\//.test(trimmed)) {
      return "❌ 已拦截：命令中包含绝对路径，不允许访问工作目录外的路径";
    }

    // ── 第三层：超时控制 + 第四层：输出大小限制 ──
    try {
      const output = await new Promise<string>((resolve) => {
        exec(
          trimmed,
          {
            cwd: this.currentDir,
            timeout: this.timeoutMs,
            maxBuffer: 10 * 1024 * 1024,
          },
          (err, stdout, stderr) => {
            let text = stdout;
            if (stderr) text += `\n[stderr]\n${stderr}`;
            if (err && err.killed) {
              text = `❌ 命令执行超时（超过 ${Math.floor(this.timeoutMs / 1000)} 秒）\n${text}`;
            } else if (err) {
              text = `⚠️ 命令返回码：${err.code ?? "未知"}\n${text}`;
            }
            resolve(text);
          },
        );
      });

      let result = output;
      if (Buffer.byteLength(result, "utf-8") > this.maxOutputBytes) {
        const truncated = Buffer.from(result, "utf-8").subarray(0, this.maxOutputBytes).toString("utf-8");
        result = `${truncated}\n\n⚠️ 输出被截断（超过 ${this.maxOutputBytes} 字节）`;
      }
      return result === "" ? "✅ 命令执行成功（无输出）" : result;
    } catch (err) {
      return `❌ 命令执行失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** cd 的特殊处理：支持沙箱内导航（与原书一致） */
  private async handleCd(command: string): Promise<string> {
    if (!this.allowCd) return "❌ cd 命令已禁用";

    const parts = command.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return `当前目录：${this.currentDir}`;

    const target = parts[1] ?? "";
    let newDir: string;
    if (target === ".") newDir = this.currentDir;
    else if (target === "~") newDir = this.workspace;
    else newDir = path.resolve(this.currentDir, target);

    // 沙箱校验
    if (!this.isInsideWorkspace(newDir)) {
      return `❌ 不允许访问工作目录外的路径：${newDir}`;
    }

    try {
      const stat = await fs.stat(newDir);
      if (!stat.isDirectory()) return `❌ 不是目录：${newDir}`;
    } catch {
      return `❌ 目录不存在：${newDir}`;
    }

    this.currentDir = newDir;
    return `✅ 切换到目录：${this.currentDir}`;
  }
}

// ── Tool 封装：注册给 ReActAgent 使用 ──────────────────────────────

/** 把 TerminalTool 包装成核心库 Tool 接口（可传入实例以共享 cwd 状态，或传入配置新建） */
export function createTerminalTool(source: TerminalTool | TerminalToolOptions): Tool {
  const terminal = source instanceof TerminalTool ? source : new TerminalTool(source);
  return {
    name: "terminal",
    description:
      "在沙箱内执行只读 shell 命令，用于即时探索文件系统（查看文件、搜索代码、分析日志等）。" +
      "可用命令：ls、cat、head、tail、find、grep、wc、sort、uniq、cut、pwd、file 等；" +
      "支持管道（|）组合，例如 `grep ERROR app.log | tail -n 5`。" +
      "禁止：修改/删除类命令、命令串联（; &&）、重定向（>）、绝对路径与 .. 逃逸。",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的 shell 命令（只读 + 白名单内）" },
      },
      required: ["command"],
    },
    async execute(rawArgs: Record<string, unknown>): Promise<string> {
      const command = rawArgs.command;
      if (typeof command !== "string") return "Error: 参数 command 必须是字符串";
      return terminal.run(command);
    },
  };
}

// ── 完整演示（无需 API key） ─────────────────────────────────────────
async function main() {
  console.log("=".repeat(80));
  console.log("TerminalTool 使用示例（JIT 上下文：按需探索文件系统）");
  console.log("=".repeat(80) + "\n");

  // 搭建演示工作区：临时目录 + 示例代码/数据/日志文件
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const workspace = await mkdtemp(path.join(os.tmpdir(), "hello-agents-ch9-ws-"));
  await fs.mkdir(path.join(workspace, "src"), { recursive: true });
  await fs.mkdir(path.join(workspace, "data"), { recursive: true });
  await fs.mkdir(path.join(workspace, "logs"), { recursive: true });

  await fs.writeFile(path.join(workspace, "README.md"), "# Demo Project\n一个演示用的数据分析项目。\n", "utf-8");
  await fs.writeFile(
    path.join(workspace, "src", "data_processor.ts"),
    `// TODO: 补充输入校验\n// TODO: 添加单元测试\nexport function processData(rows: string[]): number {\n  return rows.length;\n}\n`,
    "utf-8",
  );
  await fs.writeFile(
    path.join(workspace, "data", "sales_2024.csv"),
    `date,product,quantity,revenue\n2024-01-01,Widget A,150,4500.00\n2024-01-01,Widget B,200,8000.00\n2024-01-02,Widget A,180,5400.00\n2024-01-02,Widget C,120,3600.00\n`,
    "utf-8",
  );
  await fs.writeFile(
    path.join(workspace, "logs", "app.log"),
    `2024-01-19 15:01:02 INFO  DatabaseConnectionError: retry 1\n2024-01-19 15:01:05 INFO  request ok\n2024-01-19 15:02:10 ERROR DatabaseConnectionError: connection refused\n2024-01-19 15:02:11 ERROR TimeoutError: query took too long\n2024-01-19 15:03:00 ERROR DatabaseConnectionError: connection refused\n`,
    "utf-8",
  );

  const terminal = new TerminalTool({ workspace });
  console.log(`工作目录：${workspace}\n`);

  // 场景1：探索式导航
  console.log("=".repeat(80));
  console.log("场景1：探索式导航");
  console.log("=".repeat(80));
  console.log("1. 查看当前目录：\n" + (await terminal.run("ls -la")));
  console.log("\n2. 进入 src 目录：\n" + (await terminal.run("cd src")));
  console.log("\n3. 当前目录：\n" + (await terminal.run("pwd")));
  console.log("\n4. 查找 TODO 注释：\n" + (await terminal.run("grep -rn 'TODO' .")));
  console.log("\n5. 回到工作区根目录：\n" + (await terminal.run("cd ~")));

  // 场景2：数据文件分析
  console.log("\n" + "=".repeat(80));
  console.log("场景2：数据文件分析");
  console.log("=".repeat(80));
  console.log("1. 查看 CSV 前 5 行：\n" + (await terminal.run("head -n 5 data/sales_2024.csv")));
  console.log("\n2. 统计文件行数：\n" + (await terminal.run("wc -l data/sales_2024.csv")));
  console.log("\n3. 统计产品出现次数（管道组合）：\n" +
    (await terminal.run("tail -n +2 data/sales_2024.csv | cut -d',' -f2 | sort | uniq -c")));

  // 场景3：日志文件分析
  console.log("\n" + "=".repeat(80));
  console.log("场景3：日志文件分析");
  console.log("=".repeat(80));
  console.log("1. 查看最新错误日志：\n" + (await terminal.run("grep ERROR logs/app.log | tail -n 3")));
  console.log("\n2. 统计错误类型分布：\n" +
    (await terminal.run("grep ERROR logs/app.log | awk '{print $4}' | sort | uniq -c")));

  // 场景4：安全机制演示
  console.log("\n" + "=".repeat(80));
  console.log("安全机制演示（四层防护）");
  console.log("=".repeat(80));
  console.log("1. 尝试执行危险命令 rm：\n" + (await terminal.run("rm -rf /")));
  console.log("\n2. 尝试访问工作目录外的文件：\n" + (await terminal.run("cat /etc/passwd")));
  console.log("\n3. 尝试通过 .. 逃逸工作目录：\n" + (await terminal.run("cd ../../../etc")));
  console.log("\n4. 尝试命令串联：\n" + (await terminal.run("ls && rm -rf .")));
  console.log("\n5. 尝试输出重定向：\n" + (await terminal.run("echo hack > evil.txt")));
  console.log("\n6. 沙箱内合法导航仍然可用（先进入 data，再 .. 返回）：");
  console.log(await terminal.run("cd data"));
  console.log(await terminal.run("cd .."));
  console.log((await terminal.run("pwd")));

  console.log("\n" + "=".repeat(80));
  console.log("演示完成！TerminalTool 让 Agent 像人类开发者一样按需探索，");
  console.log("而不是把整个代码库一次性塞进上下文窗口。");
  console.log("=".repeat(80));
}

// 仅当直接执行本文件时运行演示（被 import 时静默，方便测试引用）
const isMain = process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
