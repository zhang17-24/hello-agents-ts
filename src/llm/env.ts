/**
 * 极简 .env 加载器：零依赖（不引入 dotenv）。
 *
 * 解析 KEY=VALUE 行，支持 # 注释与可选引号。
 * 不会覆盖已存在的环境变量。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnvFile(path = ".env"): void {
  let content: string;
  try {
    content = readFileSync(resolve(process.cwd(), path), "utf8");
  } catch {
    return; // 文件不存在时静默跳过，由 configFromEnv 给出明确报错
  }
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
