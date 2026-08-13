# SDD ledger — plan: hello-agents-ts Phase 2（13 章并行移植）

## 计划结构（task_plan.md 的 Phase 2 扩展）

| Task | 章节 | slug | 参考 | 说明 |
|------|------|------|------|------|
| 1 | 第一章 初识智能体 | chapter01-first-agent | docs/chapter1 + code/chapter1/FirstAgentTest.py | 第一个 Agent |
| 2 | 第二章 智能体发展史 | chapter02-history | docs/chapter2 | 纯教程为主 |
| 3 | 第五章 低代码平台 | chapter05-lowcode-platforms | docs/chapter5 | 纯教程 |
| 4 | 第六章 框架开发实践 | chapter06-frameworks | docs/chapter6 + code/chapter6 | LangChain.js 等 |
| 5 | 第八章 记忆与检索 | chapter08-memory-retrieval | docs/chapter8 + code/chapter8 | 记忆系统+向量检索 |
| 6 | 第九章 上下文工程 | chapter09-context-engineering | docs/chapter9 + code/chapter9 | 上下文管理 |
| 7 | 第十章 智能体通信协议 | chapter10-agent-protocols | docs/chapter10 + code/chapter10 | MCP/A2A |
| 8 | 第十一章 Agentic-RL | chapter11-agentic-rl | docs/chapter11 + code/chapter11 | RL（Python 专属→概念+TS 简化） |
| 9 | 第十二章 智能体性能评估 | chapter12-evaluation | docs/chapter12 + code/chapter12 | 评估 harness |
| 10 | 第十三章 智能旅行助手 | chapter13-travel-assistant | docs/chapter13 + code/chapter13 | 综合案例 |
| 11 | 第十四章 自动化深度研究 | chapter14-deep-research | docs/chapter14 + code/chapter14 | 深度研究 Agent |
| 12 | 第十五章 构建赛博小镇 | chapter15-cyber-town | docs/chapter15 + code/chapter15 | 多智能体模拟 |
| 13 | 第十六章 毕业设计 | chapter16-capstone | docs/chapter16 | 毕业设计 |

## 波次安排

- Wave A: Task 1,2,3,4（较简单）
- Wave B: Task 5,6,7,9
- Wave C: Task 8,10,11,12,13（最复杂）

## Rulings

1. **Ruling: 并行 dispatch 而非串行** — 技能默认串行是为避免文件冲突；本项目每章是独立目录且禁止 agent 触碰目录外文件，冲突面为零。为满足用户 12 小时交付约束，按波次并行（3-5 个/波）。代价：若某 agent 违反「只写自己目录」约定，需处理根文件冲突（我将检查每个 agent 的 diff）。
2. **Ruling: 不使用 git worktree** — hello-agents-ts 是全新独立仓库（非用户主项目），main 分支即工作区，无破坏风险。代价：无。
3. **Ruling: agent 不自行 commit** — 由控制器统一提交每波成果，避免并发 index.lock 竞争。代价：波内某章节失败需手工挑选提交。
4. **Ruling: 章节内新增共享代码可放 chapters/chapterNN/code/ 下** — 若某章需要辅助模块（如向量检索实现），放本章 code/ 目录内，不塞进 src/。src/ 只在明确是全书通用能力时由控制器扩展。代价：章节间可能有少量重复实现（教学项目可接受）。

## 任务进度

（未开始）

## 执行记录

- 11:20 Wave A 已 dispatch（后台并行 4 agent）：Task 1(a1ca8e43) chapter01、Task 2(a85b5440) chapter02、Task 3(a5ecf028) chapter05、Task 4(ac9f3591) chapter06
- 11:23 控制器修复核心库消息序列 bug（commit cbd749c）：ReAct 原实现每轮重复追加用户问题且首条为 assistant，改为标准交替 [system, user, assistant(tc), tool...]；PlanSolve 同步修复。测试补强断言 roles 序列。
