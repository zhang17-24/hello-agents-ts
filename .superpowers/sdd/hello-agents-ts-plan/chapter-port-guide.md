# 章节移植指南（所有实现 Agent 必读）

项目：hello-agents-ts —— 将 datawhalechina/hello-agents《从零开始构建智能体》(Python) 全书 16 章移植为 TypeScript。
仓库根：`/Users/xinyiji/Desktop/hello-agents-ts`
原书参考：`/tmp/hello-agents-ref/docs/chapterN/`（中文教程 md）+ `/tmp/hello-agents-ref/code/chapterN/`（Python 代码）

## 全局硬性约束

1. **零运行时依赖**：所有代码只用 Node 内置模块 + 原生 fetch + 项目核心库。禁止 import 任何 npm 运行时包。
2. **TypeScript strict**：`npx tsc --noEmit` 必须 0 错误（tsconfig 覆盖 chapters/ 全部代码）。禁止 `any`。verbatimModuleSyntax 开启：类型导入必须 `import type { X }`。
3. **复用核心库**：`import { ... } from "../../../src/index.js"`（相对路径从 chapters/chapterNN-xxx/code/ 算起是 ../../../src/index.js）。不要重复实现 LLM 客户端。
4. **只写自己章节目录**：`chapters/chapterNN-slug/`。禁止修改其他任何文件（src/、package.json、README.md、其他章节）。禁止 git 操作（不 commit、不 add）。
5. **中文教程**：README.md 用中文写，风格参照已完成的第 3/4/7 章（先读它们！）。
6. **代码必须可运行**：不需要 API key 的示例必须 `npx tsx <file>` 实际运行验证输出正确；需要 API key 的示例至少通过 typecheck，并在 README 注明「需要 .env 配置」。
7. **原书忠实度**：教程覆盖原书对应章节的核心概念与结构，代码是对应 Python 文件的 TS 重新实现（不是逐行翻译，但教学要点、算法逻辑要对得上）。原书使用 PyTorch/numpy/langchain 等 Python 专属库的部分，TS 版用纯 TS 实现或改为调用 OpenAI 兼容 API，并在 README 中说明差异。
8. **教程命名**：每章 README.md 标题格式 `# 第N章 XXX（TypeScript 版）`，开头放原书章节链接，格式见第 4 章 README 开头。
9. **目录名**：`chapters/chapterNN-english-slug/`，slug 已定（见任务）。

## 核心库 API 速查（src/index.ts 导出）

```typescript
import {
  // LLM 层
  LlmClient,        // new LlmClient({baseUrl, apiKey, model, timeoutMs?, maxRetries?})
  configFromEnv,    // 从 OPENAI_BASE_URL/OPENAI_API_KEY/OPENAI_MODEL 构建配置
  loadEnvFile,      // 读取 .env（不存在则静默跳过）
  LlmError,         // 带 status 的错误类
  stripCodeFence,   // 剥除 ```json 标记
  // 类型
  type ChatMessage, type ChatRequest, type ToolDefinition, type LlmConfig,
  // 工具层
  type Tool,        // { name, description, parameters(JSON Schema), execute(args) }
  ToolRegistry,     // register/registerAll/list/definitions/call(name, rawJsonArgs)
  ToolError,        // new ToolError(toolName, msg)
  calculatorTool,   // 内置计算器工具（name: "calculator"）
  // Agent 层
  SimpleAgent,      // new SimpleAgent(llm, {systemPrompt, temperature?, maxTokens?}).run(input) → {answer, totalTokens}
  ReActAgent,       // new ReActAgent(llm, {systemPrompt, tools?, maxSteps?, temperature?}).run(input) → {answer, steps, totalTokens}
  PlanSolveAgent,   // new PlanSolveAgent(llm, {systemPrompt, tools?, temperature?}).run(input) → {plan, steps, answer, totalTokens}
  ReflectionAgent,  // new ReflectionAgent(llm, {systemPrompt, reflectRounds?, temperature?}).run(input) → {rounds, answer, totalTokens}
} from "../../../src/index.js";
```

关键行为：
- `LlmClient.chat(request)` 非流式；`.chatStream(request, onDelta)` 流式；`.chatJSON<T>(request)` JSON 模式自动解析
- `ToolRegistry.call(name, rawJsonArgs)` 永不抛异常，错误返回 `Error: ...` 字符串；参数是 JSON 字符串
- `loadEnvFile()` 后 `configFromEnv()` 构建客户端；示例代码把这两行放 main() 开头

## 验证命令（在仓库根执行）

```bash
npx tsc --noEmit                    # 类型检查（必须 0 错误）
npx tsx chapters/chapterNN-xxx/code/<file>.ts   # 运行不需要 API key 的示例
npx vitest run chapters/chapterNN-xxx  # 运行本章测试（如有）
```

## 参考已完成章节（先读，保持风格一致）

- chapters/chapter04-classic-patterns/（教程 + 代码最完整：search.ts、react-prompt.ts、react.ts、plan-solve.ts、reflection.ts）
- chapters/chapter03-llm-basics/（纯算法教学：n-gram、bpe、word-embedding、transformer、qwen）
- chapters/chapter07-your-own-framework/（框架扩展：my-llm、my-calculator-tool、my-advanced-search、my-simple-agent + vitest 测试）
- tests/ 目录（mock fetch 测试范式）

## 报告契约

完成后在报告文件写：
1. 创建的文件清单
2. 运行验证的输出摘要（tsc 结果 + 每个可运行示例的输出）
3. 与原书的差异说明（哪些 Python 专属部分做了何种改编）
4. 遗留问题/风险
