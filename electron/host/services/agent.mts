// 代理服务：四个任务入口（桌面会话 / 定时唤醒续跑 / 定时任务 / IM 渠道）
// 统一的 runAgent 装配与收尾。此前每个入口各自拼 ~15 项公共选项
// （hooks/记忆页/技能/常驻规则/审计/MCP 工具/守卫回调）并重复实现
// 记忆落盘与 sleeping→唤醒登记；现在由本服务一次实现，入口只声明差异。
//
// 领域解析器（resolvers）由宿主注入：记忆/技能/唤醒/MCP 目前仍是 main.mts
// 的领域函数，后续插件化（ctx.memory/ctx.skills/...）后逐一替换。
// 本文件不依赖 electron，node --test 直测。
import { Service } from "@deepseek-ai/cordis";
import { runAgent } from "../../agent.mts";
import { randomUUID } from "node:crypto";
import { shouldContinueGoal } from "../../goal.mts";
import { assertDshModelSettings } from "../dsh-runtime/model-settings.mts";
import { resolveModelContextLimit } from "../../model-context.ts";
import { activePermissions } from '../../active-permissions.mts';
import "../events.mts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    agent: AgentService;
  }
}

// 循环续跑的推进提示（原 desktop 入口逐字保留）
const LOOP_CONTINUE_PROMPT = "请继续推进任务：实际检查结果，完成剩余工作，全部满足验收条件后再交付。";

// 停止只改变本轮的结论。已经执行并收集的记录仍需交给会话存档，供下一轮接着做。
function stoppedRunResult(result) {
  const { finalText, dshTurns, executedMessages, workingContext, plan, changes } = result;
  return { status: "cancelled", finalText: finalText || "",
    ...(dshTurns ? { dshTurns } : {}),
    ...(executedMessages ? { executedMessages } : {}),
    ...(workingContext !== undefined ? { workingContext } : {}),
    ...(plan ? { plan } : {}),
    ...(changes ? { changes } : {}),
  };
}

export class AgentService extends Service {
  resolvers;
  startBackgroundTask;

  constructor(ctx, config = {} as any) {
    super(ctx, "agent");
    this.resolvers = config.resolvers;
    this.startBackgroundTask = config.startBackgroundTask;
  }

  // 入口取消信号（agentState.cancelled、渠道中止表等）与全局退出信号合并
  combinedIsCancelled(options) {
    return () => Boolean(this.resolvers.isShuttingDown() || options.isCancelled?.());
  }

  async run(options = {} as any) {
    const { settings, sessionId, approvalMode, prompt = "" } = options;
    const runtime = options.runtime ?? this.ctx.get('sessions')?.get(sessionId)?.runtime;
    assertDshModelSettings(runtime, settings);
    // 渠道任务的 workspacePath 会被 switch_workspace 工具中途改写：支持传函数，
    // 运行起始用调用时的值，记忆落盘/唤醒登记用当时的最新值
    const resolveWorkspacePath = () => String(
      typeof options.workspacePath === "function" ? options.workspacePath() : options.workspacePath || "",
    ).trim();
    const workspacePath = resolveWorkspacePath();
    const isCancelled = this.combinedIsCancelled(options);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])]);
    const cancellation = setInterval(() => { if (isCancelled()) controller.abort(new Error("任务已停止")); }, 50);
    cancellation.unref();
    const permissions = activePermissions(approvalMode,
      listener => this.ctx.settings.onApprovalModeChange(listener), options.requestApproval, signal);
    let onExtraTool;
    try {
      // 远程任务默认不加载桌面端已登录的个人 MCP 工具，防止借助外部插件或个人网盘扩大权限
      const extraTools = options.remoteRun
        ? [...(options.extraTools || [])]
        : [
            ...this.resolvers.agentExtraTools(await this.resolvers.mcpExtraTools(settings)),
            ...(options.extraTools || []),
          ];
      // 外部工具路由：入口可传入定制路由（渠道媒体接管/工作区切换重建），否则按
      // routerOptions 自建；dispose 统一在收尾执行（含入口定制路由的 .dispose）
      onExtraTool = options.onExtraTool
        ?? this.resolvers.createExtraToolRouter(settings, workspacePath, {
          ...options.routerOptions, sessionId, runId: options.routerOptions?.runId || options.runId || randomUUID(), signal,
        });
      onExtraTool?.setExecutionContext?.({ sessionId, runId: options.runId || options.routerOptions?.runId || randomUUID(), signal });
      const effectiveContextLimit = options.contextLimit ?? resolveModelContextLimit({
        model: settings?.model,
        endpoint: settings?.endpoint,
        overrides: settings?.contextLimitOverrides,
      });
      const emit = (agentEvent) => {
        if (agentEvent?.type === 'token-usage') this.ctx.mods.recordUsage(sessionId, agentEvent, effectiveContextLimit);
        if (agentEvent?.type === "skill-saved" && !agentEvent.persisted) void this.resolvers.appendSkill(agentEvent.item);
        if (agentEvent?.type === "token-usage") void this.resolvers.appendUsageStat(agentEvent);
        options.emit?.(agentEvent);
      };
      const loop = options.loop || { enabled: false, iteration: 1, maximum: 1 };
      let iterationMessages = options.conversation;
      while (true) {
        onExtraTool?.setExecutionResult?.(null);
        await this.ctx.mods.dispatch(sessionId,'turn.start',{turnId:options.runId||sessionId},async()=>({}),signal);
        if (options.loopStateEvents) {
          emit({ type: "loop-state", active: loop.enabled, iteration: loop.iteration, maximum: loop.maximum, status: "正在执行" });
        }
        const result = runtime === 'dsh'
          ? await this.ctx.dshRuntime.run({ ...options, settings, workspacePath, sessionId, approvalMode,
            contextLimit: effectiveContextLimit,
            getApprovalMode: permissions.getMode, requestApproval: permissions.request,
            prompt: loop.iteration > 1 ? LOOP_CONTINUE_PROMPT : prompt, signal, emit, resolvers: this.resolvers,
            conversation: iterationMessages, extraTools, onExtraTool })
          : await runAgent({
          settings,
          workspacePath,
          contextLimit: effectiveContextLimit,
          ...(options.workingContext !== undefined ? { workingContext: options.workingContext } : {}),
          hooks: await this.resolvers.readHooks(workspacePath),
          ...(options.goal !== undefined ? { goal: options.goal } : {}),
          conversation: iterationMessages,
          // 会话记忆读取（若为远程任务，则由 main.mts 在 resolvers 层或下述 filterMemoryPages 按授权目录收紧）
          memoryPages: await this.resolvers.readMemoryPages(sessionId),
          ...(Array.isArray(options.remoteMemoryScope) ? { remoteMemoryScope: options.remoteMemoryScope } : {}),
          memoryReviewDue: options.memoryReviewDue ?? !options.nonInteractive,
          skills: await this.resolvers.readSkills(workspacePath),
          skillStore: {
            read: () => this.resolvers.readSkills(resolveWorkspacePath()),
            append: item => this.ctx.dshRuntime.writeNative(async () => { signal.throwIfAborted(); return this.ctx.skills.append(item); }),
            update: item => this.ctx.dshRuntime.writeNative(async () => { signal.throwIfAborted(); return this.ctx.skills.update(item); }),
          },
          history: this.resolvers.history(),
          loop,
          approvalMode,
          getApprovalMode: permissions.getMode,
          standingRules: await this.resolvers.readStandingRules(),
          audit: (entry) => this.resolvers.auditRecord({ ...(options.auditExtras || {}), sessionId, approvalMode: permissions.getMode(), ...entry }),
          extraTools,
          onExtraTool,
          // 插件策略接缝：tools/pre-execute waterfall 事件（见 host/events.mts）。
          // 用户/工作区钩子在 runAgent 内先行判定，事件只能追加限制。
          // cordis 的 waterfall 把「最后一个实参」当作兜底函数（无监听器时调用它），
          // 其余实参会原样传给监听器并追加 next。因此必须显式传兜底 `() => null`，
          // 否则无监听器时 cordis 会对 null 调用 → TypeError: inner is not a function，
          // 每个工具调用都会打断整个任务；漏传还会让监听器少收到一个实参
          // （current 槽位变成 next，next 变成 undefined）。
          beforeToolExecute: async ({ name, args }) => {
            return await this.ctx.waterfall("tools/pre-execute", name, args, null, () => null);
          },
          aroundToolCall: ({name,args,execute})=>this.ctx.mods.aroundTool(sessionId,name,args,execute,signal),
          emit,
          isCancelled,
          signal,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          sleepGuard: () => this.resolvers.hasPendingWakeForSession(sessionId),
          sessionId,
          creationMode: Boolean(options.creationMode),
          trustedWriteRoots: Array.isArray(options.trustedWriteRoots) ? options.trustedWriteRoots : [],
          managedPluginsRoot: String(options.managedPluginsRoot || ""),
          isChannel: Boolean(options.isChannel),
          headless: Boolean(options.headless),
          nonInteractive: Boolean(options.nonInteractive),
          extraBeforeToolExecute: options.extraBeforeToolExecute || null,
          startBackgroundTask: (p) => this.startBackgroundTask({ ...p, sessionId: p.sessionId || sessionId }),
          // 插件命令环境变量注入：优先经 Cordis command/resolve-env waterfall 事件由插件提供，
          // 兼容测试直接传入 resolvers.skillAuthEnv；缺省时回退 null
          skillAuthEnv: async (command: string) => {
            const fromEvent = await this.ctx.waterfall("command/resolve-env", command, null, () => null);
            if (fromEvent) return fromEvent;
            return typeof this.resolvers.skillAuthEnv === "function" ? this.resolvers.skillAuthEnv(command) : null;
          },
          requestApproval: permissions.request,
          requestUserInput: options.requestUserInput,
        });
        onExtraTool?.setExecutionResult?.(result);
        await this.ctx.mods.dispatch(sessionId,'turn.complete',{turnId:options.runId||sessionId,answer:result.finalText||'',isAborted:isCancelled() || signal.aborted},async()=>({}),signal.aborted?undefined:signal)
          .catch(error => { if (!signal.aborted) throw error; });
        // 每轮任务结束前都做记忆复盘落盘（四个入口原行为一致）
        const memoryWorkspacePath = resolveWorkspacePath();
        for (const memory of this.resolvers.memoriesFromAgentResult(result)) {
          if (isCancelled() || signal.aborted) break;
          await this.resolvers.appendMemory(memory, memoryWorkspacePath, sessionId);
        }
        if (isCancelled()) {
          await options.onCancelled?.();
          return stoppedRunResult(result);
        }
        if (signal.aborted || result.status === "cancelled") return stoppedRunResult(result);
        if (onExtraTool?.hasPendingHumanHandoff?.()) {
          return { ...result, status: 'paused', goalAchieved: false, reason: '网页等待人工处理，处理完成后可继续。' };
        }
        if (result.status === "sleeping" && result.wake) {
          // 主动挂起（self-wake）：登记唤醒记录，到点由调度 tick 续跑
          await this.resolvers.registerWake({
            sessionId,
            ...(options.scheduleId ? { scheduleId: options.scheduleId } : {}),
            workspacePath: resolveWorkspacePath(),
            // 续跑入口把运行模式提升为 auto，但唤醒记录仍登记原模式
            approvalMode: options.wakeApprovalMode ?? approvalMode,
            wake: result.wake,
            prompt,
            finalText: result.finalText,
          });
          if (isCancelled() || signal.aborted) {
            await options.onCancelled?.();
            return stoppedRunResult(result);
          }
          // 唤醒登记后的入口收尾（定时计划标记 sleeping 等）
          await options.afterWakeRegister?.(result);
          return result;
        }
        const shouldContinue = loop.enabled
          && result.status === "done"
          && shouldContinueGoal(result, options.goal)
          && loop.iteration < loop.maximum;
        if (!shouldContinue) {
          if (loop.enabled && options.goal && result.status === 'done' && !result.goalAchieved && loop.iteration >= loop.maximum) {
            return { ...result, status: 'paused', reason: `已推进 ${loop.maximum} 轮，目标尚未确认完成，可继续推进。` };
          }
          return result;
        }
        loop.iteration += 1;
        iterationMessages = [
          ...iterationMessages,
          { role: "assistant", content: result.finalText || "" },
          { role: "user", content: LOOP_CONTINUE_PROMPT },
        ];
      }
    } finally {
      permissions.dispose();
      clearInterval(cancellation);
      controller.abort(new Error("任务已结束"));
      try {
        await onExtraTool?.dispose?.();
      } catch (disposeError: any) {
        console.warn("[agent] onExtraTool dispose failed:", disposeError);
      }
    }
  }
}
