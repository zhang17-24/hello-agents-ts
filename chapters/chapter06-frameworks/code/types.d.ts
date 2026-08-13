/**
 * 最小类型桩（stub）——仅供仓库根 `npx tsc --noEmit` 使用。
 *
 * 本章代码依赖的 npm 包（langchain / llamaindex / @langchain/langgraph / zod 等）
 * 不会被安装到仓库根 node_modules（本章允许声明依赖但不安装）。
 * TypeScript 的模块解析在找不到真实包时，会回退到这里的 ambient 声明，
 * 从而保证全仓库 typecheck 通过。
 *
 * 重要：这些声明只覆盖示例代码用到的 API 表面，且按所安装版本的真实签名
 * 编写。当你在 code/ 目录执行 `npm install` 后，真实的包类型会优先生效
 * （node_modules 解析优先于 ambient 声明），本文件自动让位，不会产生冲突。
 */

/** zod（结构化输出 schema，llamaindex / langchain 生态共用） */
declare module "zod" {
  export interface ZodType<Output = unknown> {
    parse(data: unknown): Output;
    safeParse(
      data: unknown,
    ): { success: true; data: Output } | { success: false; error: Error };
  }
  export namespace z {
    /** 从 schema 推导出输出类型：z.infer<typeof MySchema> */
    type infer<T extends ZodType<unknown>> =
      T extends ZodType<infer U> ? U : never;
    function object<T extends Record<string, ZodType<unknown>>>(
      shape: T,
    ): ZodType<{ [K in keyof T]: T[K] extends ZodType<infer U> ? U : never }>;
    function string(): ZodType<string>;
    function number(): ZodType<number>;
    function boolean(): ZodType<boolean>;
    function array<T extends ZodType<unknown>>(
      item: T,
    ): ZodType<Array<T extends ZodType<infer U> ? U : never>>;
  }
}

/** @langchain/core/messages：消息类型 */
declare module "@langchain/core/messages" {
  export interface ToolCall {
    id?: string;
    name: string;
    args: Record<string, unknown>;
  }
  export class BaseMessage {
    content: string;
  }
  export class HumanMessage extends BaseMessage {
    constructor(content: string);
  }
  export class AIMessage extends BaseMessage {
    constructor(content: string);
    tool_calls?: ToolCall[];
  }
  export class SystemMessage extends BaseMessage {
    constructor(content: string);
  }
  export class ToolMessage extends BaseMessage {
    constructor(fields: { content: string; tool_call_id: string });
  }
}

/** @langchain/core/runnables：LCEL 可运行单元 */
declare module "@langchain/core/runnables" {
  export interface Runnable<Input, Output> {
    invoke(input: Input): Promise<Output>;
    pipe<Output2>(next: Runnable<Output, Output2>): Runnable<Input, Output2>;
  }
}

/** @langchain/core/prompts：提示词模板 */
declare module "@langchain/core/prompts" {
  export class PromptTemplate {
    static fromTemplate(template: string): PromptTemplate;
    invoke(values: Record<string, unknown>): Promise<string>;
    pipe<Output>(
      next: import("@langchain/core/runnables").Runnable<
        string | import("@langchain/core/messages").BaseMessage[],
        Output
      >,
    ): import("@langchain/core/runnables").Runnable<
      Record<string, unknown>,
      Output
    >;
  }
}

/** @langchain/core/tools：工具定义 */
declare module "@langchain/core/tools" {
  export class StructuredTool {
    name: string;
    description: string;
    schema: import("zod").ZodType<unknown>;
    invoke(input: unknown): Promise<string>;
  }
  export function tool<Input, Output>(
    fn: (input: Input) => Output | Promise<Output>,
    fields: {
      name: string;
      description: string;
      schema: import("zod").ZodType<Input>;
    },
  ): StructuredTool;
}

/** @langchain/openai：OpenAI 兼容模型（ChatOpenAI，本身是 Runnable） */
declare module "@langchain/openai" {
  export class ChatOpenAI
    implements
      import("@langchain/core/runnables").Runnable<
        | import("@langchain/core/messages").BaseMessage[]
        | string,
        import("@langchain/core/messages").AIMessage
      >
  {
    constructor(fields: {
      modelName?: string;
      apiKey?: string;
      temperature?: number;
      configuration?: { baseURL?: string };
    });
    invoke(
      input:
        | import("@langchain/core/messages").BaseMessage[]
        | string,
    ): Promise<import("@langchain/core/messages").AIMessage>;
    pipe<Output2>(
      next: import("@langchain/core/runnables").Runnable<
        import("@langchain/core/messages").AIMessage,
        Output2
      >,
    ): import("@langchain/core/runnables").Runnable<
      import("@langchain/core/messages").BaseMessage[] | string,
      Output2
    >;
    bindTools(
      tools: import("@langchain/core/tools").StructuredTool[],
    ): import("@langchain/core/runnables").Runnable<
      import("@langchain/core/messages").BaseMessage[],
      import("@langchain/core/messages").AIMessage
    >;
  }
}

/** @langchain/langgraph：图编排（State / Node / Edge） */
declare module "@langchain/langgraph" {
  export const START: "__start__";
  export const END: "__end__";
  export interface AnnotationSpec<T> {
    reducer?: (left: T, right: T) => T;
    default?: () => T;
  }
  export function Annotation<T>(spec: AnnotationSpec<T>): AnnotationSpec<T>;
  export namespace Annotation {
    function Root<S extends object>(spec: {
      [K in keyof S]: AnnotationSpec<S[K]>;
    }): S;
  }
  export interface CompiledStateGraph<S extends object> {
    invoke(input: Partial<S>): Promise<S>;
  }
  export class StateGraph<S extends object> {
    constructor(state: S);
    addNode<K extends string>(
      name: K,
      fn: (state: S) => Partial<S> | Promise<Partial<S>>,
    ): this;
    addEdge(
      from: string | typeof START,
      to: string | typeof END,
    ): this;
    compile(): CompiledStateGraph<S>;
  }
}

/** @llamaindex/openai：LlamaIndex.TS 的 OpenAI 兼容模型 */
declare module "@llamaindex/openai" {
  export interface LlamaChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
  }
  export class OpenAI {
    constructor(config?: { model?: string; apiKey?: string; baseURL?: string });
    chat(params: {
      messages: readonly LlamaChatMessage[];
    }): Promise<{ message: { role: "assistant"; content: string } }>;
  }
}

/** @llamaindex/workflow-core：事件驱动工作流引擎 */
declare module "@llamaindex/workflow-core" {
  export interface WorkflowEventData<Data> {
    readonly data: Data;
  }
  export interface WorkflowEvent<Data = void> {
    with(data: Data): WorkflowEventData<Data>;
    include(event: unknown): event is WorkflowEventData<Data>;
  }
  export function workflowEvent<Data = void>(config?: {
    debugLabel?: string;
  }): WorkflowEvent<Data>;
  export interface WorkflowStream {
    on<Data>(
      event: WorkflowEvent<Data>,
      handler: (event: WorkflowEventData<Data>) => void,
    ): () => void;
  }
  export interface WorkflowContext {
    readonly stream: WorkflowStream;
    readonly signal: AbortSignal;
    sendEvent: (...events: Array<WorkflowEventData<unknown>>) => void;
  }
  export interface Workflow {
    handle<In, Out>(
      accept: readonly WorkflowEvent<In>[],
      handler: (
        context: WorkflowContext,
        event: WorkflowEventData<In>,
      ) =>
        | WorkflowEventData<Out>
        | Promise<WorkflowEventData<Out>>
        | void,
    ): void;
    createContext(): WorkflowContext;
  }
  export function createWorkflow(): Workflow;
}

/**
 * @microsoft/autogen：AutoGen 官方 JS SDK（原书 Python 0.7.4 的 JS 版）。
 * 注意：截至 2026-08 该包尚未发布到 npm（见 README 6.2.1），
 * 此处按官方设计 API（与 Python 0.7.4 命名对齐）声明，供 typecheck 使用。
 */
declare module "@microsoft/autogen" {
  export class OpenAIChatCompletionClient {
    constructor(config: { model: string; apiKey?: string; baseURL?: string });
  }
  export class AssistantAgent {
    constructor(
      name: string,
      modelClient: OpenAIChatCompletionClient,
      options: { systemMessage?: string },
    );
    name: string;
  }
  export class UserProxyAgent {
    constructor(
      name: string,
      options: { description?: string; systemMessage?: string },
    );
    name: string;
  }
  export class TextMentionTermination {
    constructor(text: string);
  }
  export interface TeamMessage {
    source: string;
    content: string;
  }
  export class RoundRobinGroupChat {
    constructor(
      participants: Array<AssistantAgent | UserProxyAgent>,
      options: {
        terminationCondition?: TextMentionTermination;
        maxTurns?: number;
      },
    );
    runStream(task: string): AsyncIterable<TeamMessage>;
    run(task: string): Promise<{ messages: TeamMessage[] }>;
  }
}

/** dotenv：读取 .env */
declare module "dotenv" {
  export function config(options?: { path?: string }): { error?: Error };
}
