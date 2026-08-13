# hello-agents-ts 任务计划

> 目标：将 datawhalechina/hello-agents《从零开始构建智能体》全部 16 章移植为 TypeScript（代码 + 每章教程），
> MIT 协议 + 注明灵感来源，发布到 GitHub zhang17-24/hello-agents-ts（公开仓库）。
> 用户离开 ~12 小时，全程自主执行，不停下提问。会话恢复：重读本文件 + progress.md + findings.md。

## 全局约定

- 项目根：`/Users/xinyiji/Desktop/hello-agents-ts`
- 参考源：`/tmp/hello-agents-ref`（tarball 解压，docs/ + code/）
- 技术栈：Node 18+，TypeScript strict，零运行时依赖（原生 fetch，OpenAI 兼容协议）
- 运行方式：`npx tsx <file>`；测试：vitest；类型检查：`npx tsc --noEmit`
- API 配置：环境变量 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL（.env.example 已提供）
- 核心库位于 `src/`，各章代码位于 `chapters/chapterNN-slug/`，各章教程为 `chapters/chapterNN-slug/README.md`
- 教程统一为 TS 视角（概念讲解 + TS 代码 + 运行方式），中文
- 所有章节代码复用 `src/` 核心库（第 3/4/7 章的沉淀）

## 阶段进度

### Phase 0 — 环境准备与发布链路 [in_progress]

- [x] 项目骨架（package.json / tsconfig / LICENSE / README / .env.example / .gitignore）
- [x] git init + 首次 commit（c021405）
- [x] 参考仓库下载到 /tmp/hello-agents-ref（tarball 方式，git clone 因网络失败）
- [x] SSH 认证可用：`~/.ssh/github_omp` → zhang17-24（git push 可用）
- [ ] 创建 GitHub 仓库 zhang17-24/hello-agents-ts —— **受阻**，详见 findings.md「发布通道」
- [ ] 首次 push

### Phase 1 — 核心基础设施（src/）+ 第 3/4/7 章 [in_progress]

- [x] src/llm/types.ts —— 消息/请求/响应类型，LlmError
- [x] src/llm/client.ts —— OpenAI 兼容客户端（chat/chatStream/chatJSON/重试）
- [x] src/tools/tool.ts —— Tool 接口 + ToolRegistry
- [x] src/tools/calculator.ts —— 计算器工具（白名单安全求值）
- [x] src/agents/react-agent.ts —— ReAct Agent（推理-行动循环）
- [ ] src/agents/simple-agent.ts
- [ ] src/agents/plan-solve.ts
- [ ] src/agents/reflection.ts
- [ ] src/index.ts 统一导出
- [ ] tests/ 单元测试（vitest，mock fetch）
- [ ] chapters/chapter03-llm-basics/（教程 + 代码）
- [ ] chapters/chapter04-classic-patterns/（教程 + 代码）
- [ ] chapters/chapter07-your-own-framework/（教程 + 代码）
- [ ] npm install + tsc --noEmit 通过 + 测试通过
- [ ] commit

### Phase 2 — 并行移植其余 13 章 [pending]

- [ ] chapter01-first-agent（初识智能体）
- [ ] chapter02-history（智能体发展史，纯教程为主）
- [ ] chapter05-lowcode-platforms（低代码平台，纯教程）
- [ ] chapter06-frameworks（框架开发实践：LangChain.js 等）
- [ ] chapter08-memory-retrieval（记忆与检索）
- [ ] chapter09-context-engineering（上下文工程）
- [ ] chapter10-agent-protocols（MCP/A2A 通信协议）
- [ ] chapter11-agentic-rl（Agentic-RL，Python 专属部分改写为概念+TS 示例）
- [ ] chapter12-evaluation（性能评估）
- [ ] chapter13-travel-assistant（智能旅行助手综合案例）
- [ ] chapter14-deep-research（自动化深度研究）
- [ ] chapter15-cyber-town（赛博小镇多智能体模拟）
- [ ] chapter16-capstone（毕业设计）
- 每章完成后 commit

### Phase 3 — 整合、验证与发布 [pending]

- [ ] README 完善（章节索引校验、使用说明）
- [ ] npm run typecheck 全绿
- [ ] npm test 通过
- [ ] 核心示例冒烟测试（无 API key 时用 mock）
- [ ] 创建 GitHub 仓库（重试浏览器路线）
- [ ] git push -u origin main + tag v0.1.0

## 错误记录

| 错误 | 尝试 | 解决 |
|------|------|------|
| git clone github.com 失败（early EOF） | 1 | 改用 codeload tarball 下载成功 |
| security find-generic-password -w 挂起（弹窗） | 1 | 放弃 keychain 路线，改浏览器路线 |
| web-devhander eval 全部 Permission denied（inspected 页面疑似 chrome-error） | 1 | 待恢复；navigate_to 同样失败 |
| osascript 控制 Chrome 超时（TCC 弹窗） | 1 | 放弃 AppleScript 路线 |
| chrome-devtools-mcp 浏览器未登录 GitHub | 1 | 只能作为备选，无密码无法登录 |
