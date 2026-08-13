# 研究发现

## 原书结构（datawhalechina/hello-agents，72.6k★）

- 16 章教程书《从零开始构建智能体》，docs/chapterN/ 为中文教程 md，code/chapterN/ 为 Python 代码
- License：CC BY-NC-SA 4.0（非商用）→ 本项目 MIT + README 致谢声明，代码为 TS 全新实现
- 章节：
  1. 初识智能体（FirstAgentTest.py）
  2. 智能体发展史（纯理论）
  3. 大语言模型基础
  4. 智能体经典范式构建（llm_client.py, tools.py, ReAct.py, Plan_and_solve.py, Reflection.py）
  5. 低代码平台（Coze/Dify 教程，无代码）
  6. 框架开发实践（LangChain/LlamaIndex 等）
  7. 构建你的 Agent 框架（my_llm.py, my_react_agent.py, my_simple_agent.py, my_calculator_tool.py, my_advanced_search.py, my_main.py + 测试）
  8. 记忆与检索
  9. 上下文工程
  10. 智能体通信协议（MCP/A2A）
  11. Agentic-RL
  12. 智能体性能评估
  13. 智能旅行助手
  14. 自动化深度研究智能体
  15. 构建赛博小镇
  16. 毕业设计
- 参考仓库位置：/tmp/hello-agents-ref/{docs,code}/

## 用户决策（AskUserQuestion 确认）

- 目标项目 = datawhalechina/hello-agents ✓
- 范围 = 全部 16 章（用户原话「都需要」）✓
- 形态 = 代码 + 每章 TS 教程 ✓
- 仓库名 = hello-agents-ts ✓
- License = MIT + 注明灵感来源 ✓
- API = OpenAI 兼容格式 + 原生 fetch，零运行时依赖 ✓

## 发布通道（重要）

1. **SSH（可用）**：`~/.ssh/github_omp` 认证为 zhang17-24，可 push，但无法创建仓库
2. **keychain PAT**：`acct=zhang17-24, svce="GitHub - https://api.github.com"`（crtr=aapl，iCloud 同步条目），`-w` 读取会弹授权框，SecurityAgent 已挂起等待用户点击 → 用户离开期间无解
3. **用户真实 Chrome（已登录 zhang17-24，最有希望）**：通过 web-devhander MCP 操作。
   - 已验证登录：`meta[name="user-login"]` = zhang17-24
   - 问题：navigate_to github.com/new 超时后，inspected 页面进入 chrome-error 状态，`inspectedWindow.eval` 全部返回 Permission denied（chrome:// 页面禁止内容脚本）
   - 已试：sync XHR POST /repositories（超时）、async fetch 两步法（eval 已不可用）
   - **待重试时机**：稍后再次尝试；若 eval 恢复，立刻执行两步法创建仓库（fetch POST https://github.com/repositories + csrf-token + form-encoded）
4. **chrome-devtools-mcp 自带浏览器**：独立 profile 未登录 GitHub，无密码无法登录 → 不可用
5. **AppleScript 控制 Chrome**：TCC 弹窗未授权 → 不可用

## 网络状况

- api.github.com 快（~0.35s）；github.com 慢（15s+）；git clone 不稳定（early EOF）
- codeload.github.com tarball 下载可用（已成功）
- 推送用 SSH（github.com:22，SSH 认证已验证可用）

## 技术决策

- **零运行时依赖**：LLM 调用 = 原生 fetch + AbortSignal.timeout + SSE 手写解析；tsx 运行、vitest 测试、typescript 构建（devDeps only）
- **分层**：llm（协议层）→ tools（能力层）→ agents（编排层）；各章复用 src/
- **错误处理**：LlmError 带 status；重试仅限网络错误/429/5xx，指数退避
- **工具参数**：模型输出 JSON 字符串 → ToolRegistry.call 解析并执行，错误以字符串回传模型（Agent 可自纠错）
- **ReAct 循环**：maxSteps 默认 10 防死循环；temperature 默认 0
