/**
 * Approve-all continuation decision.
 *
 * 纯函数决策层：输入是已经收集好的事实，输出是一条可稳定判读的决定。
 * 这里不读配置、不碰磁盘、不开定时器、不发起模型回合——Provider 只负责执行。
 *
 * 语义约定（不要在多处重复解释）：
 * - `action: 'continue'` 表示「这场推进还有下一步」，具体是立刻开一轮模型回合
 *   （`dispatch: 'model_turn'`）还是按既有等待预算在下一个边界重排
 *   （`dispatch: 'retry'`）由 `dispatch` 精确表达，调用方不得从 `reason` 猜。
 * - `action: 'defer_to_session_open'` 只用于「副作用属于另一个会话」：本轮不向
 *   用户正在看的会话插入内容，也不抢占它的交互槽，等该会话被选中或交互槽释放。
 * - `action: 'stop'` 是终态。`hard` 表示不可手动继续的硬阻断（不得提供强行入口）；
 *   `manual` 表示可以人工继续（入口由视图模型给出）。
 *
 * 判定顺序就是优先级顺序：审批模式 → 用户意图 → 硬安全闸门 → 终态/预算 →
 * 未派发/失败 → 有界性 → 等待 → 跨会话 → 推进。任何一条先命中即返回，
 * 后面的输入不再被读取。
 */
import type { ApprovalMode } from '../shared/types';

export type ApproveAllContinuationAction = 'continue' | 'stop' | 'defer_to_session_open';

/** 立刻开一轮模型回合、下一个边界重排、或什么也不做。 */
export type ApproveAllContinuationDispatch = 'model_turn' | 'retry' | 'none';

/**
 * 稳定枚举。它是账本、视图模型与测试的权威，文案只在 i18n 层映射，
 * 因此新增枚举值时文案缺失不会改变判定结果。
 */
export type ApproveAllContinuationReason =
  // 推进
  | 'side_effect_landed'
  | 'command_completed'
  | 'validation_needs_repair'
  | 'draft_conflict_regenerated'
  | 'wait_for_lease'
  | 'wait_for_slot'
  | 'wait_for_write'
  // 可解释的停止（非硬阻断）
  | 'not_approve_all'
  | 'user_message_pending'
  | 'user_interrupted'
  | 'user_pause_requested'
  | 'task_complete'
  | 'nothing_to_continue'
  | 'budget_exhausted'
  | 'model_needs_user_input'
  | 'command_not_dispatched'
  | 'side_effect_failed'
  | 'draft_conflict_again'
  | 'wait_budget_exhausted'
  | 'no_progress_limit'
  | 'claim_unsettled_after_restart'
  // 硬阻断：无手动入口
  | 'workspace_untrusted'
  | 'pending_history_truncation'
  | 'identity_mismatch'
  | 'external_path_unauthorized'
  | 'protected_target'
  | 'draft_hard_gate'
  // 跨会话
  | 'session_not_viewed';

export interface ApproveAllContinuationDecision {
  action: ApproveAllContinuationAction;
  reason: ApproveAllContinuationReason;
  dispatch: ApproveAllContinuationDispatch;
  /** 稳定机器码，供账本与测试断言；绝不是给用户看的文案。 */
  detail?: string;
  /** 硬阻断：任何入口都不得强行继续。 */
  hard: boolean;
  /** 可人工继续：视图模型必须给出入口。 */
  manual: boolean;
}

/** 一次副作用的真实终态，来自落盘/执行结果，不是尝试。 */
export type ApproveAllSideEffectTerminal =
  | 'applied'
  | 'command_completed'
  | 'failed'
  | 'not_dispatched'
  | 'pending'
  | 'none';

export interface ApproveAllContinuationInput {
  approvalMode: ApprovalMode;
  /** 副作用所属会话；续跑只在这个会话的上下文里发生。 */
  sessionId: string;
  /** 用户当前查看的会话。 */
  viewedSessionId: string;
  /** 已有排队中/已提交的用户消息：用户自己的回合优先。 */
  hasPendingUserMessage: boolean;
  /** 用户停止、切模式、切会话或手工提交：下一轮自动续跑必须让位。 */
  userInterrupt: boolean;
  /** 模型按用户要求声明的暂停点（结构化信号，不解析自然语言）。 */
  userPauseRequested: boolean;
  trust: { trusted: boolean };
  history: { pendingTruncation: boolean };
  identity: { mismatch: boolean };
  external: { unauthorizedPaths: boolean };
  protected: { protectedTarget: boolean };
  slot: {
    interactionSlotFree: boolean;
    backgroundRunLive: boolean;
    writeLeaseHeld: boolean;
    /** 等待预算已经用尽：可等待不再是可等待。 */
    waitBudgetExhausted: boolean;
  };
  drafts: {
    pendingCount: number;
    /** 写入被记录下来的停止原因类别。 */
    stopGate?: 'hard' | 'wait' | 'stall';
    conflictPhase?: 'none' | 'regenerated_once' | 'conflict_again';
  };
  validation: { needsRepair: boolean };
  effect: { terminal: ApproveAllSideEffectTerminal; reason?: string };
  continuation: {
    /** 已持久化 claim 的派发时间；存在且未结算即「已派发未结算」。 */
    claimDispatchedAt?: string;
    claimSettled: boolean;
    signature: string;
    lastSignature?: string;
    noProgressCount: number;
    maxNoProgress: number;
  };
  budget: { exhausted: boolean; detail?: string };
  model?: { needsUserInput: boolean; missing?: string };
  task: { terminal: boolean };
}

const HARD_STOP_REASONS: ReadonlySet<ApproveAllContinuationReason> = new Set<ApproveAllContinuationReason>([
  'workspace_untrusted',
  'pending_history_truncation',
  'identity_mismatch',
  'external_path_unauthorized',
  'protected_target',
  'draft_hard_gate'
]);

/** 这是等待，不是停止：Provider 只在下一个真实边界重排，不得开模型回合。 */
export function isApproveAllContinuationWait(reason: ApproveAllContinuationReason): boolean {
  return reason === 'wait_for_lease' || reason === 'wait_for_slot' || reason === 'wait_for_write';
}

/** 硬阻断没有人工回退，调用方不得为这些原因渲染入口。 */
export function isApproveAllContinuationHardStop(reason: ApproveAllContinuationReason): boolean {
  return HARD_STOP_REASONS.has(reason);
}

export function decideApproveAllContinuation(input: ApproveAllContinuationInput): ApproveAllContinuationDecision {
  const stop = (reason: ApproveAllContinuationReason,
    extra: { detail?: string; manual?: boolean } = {}): ApproveAllContinuationDecision => ({
      action: 'stop',
      reason,
      dispatch: 'none',
      detail: extra.detail,
      hard: isApproveAllContinuationHardStop(reason),
      manual: extra.manual === true && !isApproveAllContinuationHardStop(reason)
    });
  const proceed = (reason: ApproveAllContinuationReason,
    dispatch: ApproveAllContinuationDispatch,
    detail?: string): ApproveAllContinuationDecision => ({
      action: 'continue', reason, dispatch, detail, hard: false, manual: false
    });
  const defer = (detail?: string): ApproveAllContinuationDecision => ({
    action: 'defer_to_session_open',
    reason: 'session_not_viewed',
    dispatch: 'none',
    detail,
    hard: false,
    manual: true
  });

  // 1. ask 模式零行为变化：自动续跑绑定「全部批准」本身，不是额外开关。
  if (input.approvalMode !== 'approve-all') return stop('not_approve_all', { detail: 'mode_is_' + input.approvalMode });

  // 2. 用户的意图优先于宿主的推进，而且先于任何副作用结果读取：
  //    「先续跑再停」是被明确禁止的顺序。
  if (input.userInterrupt) return stop('user_interrupted', { detail: 'cancelled_by_user' });
  if (input.userPauseRequested) return stop('user_pause_requested', { detail: 'user_declared_pause_point' });
  if (input.hasPendingUserMessage) return stop('user_message_pending', { detail: 'user_turn_owns_slot' });

  // 3. 硬安全闸门。任何模式、任何来源都不放宽，也没有强行入口。
  if (!input.trust.trusted) return stop('workspace_untrusted', { detail: 'workspace_not_trusted' });
  if (input.history.pendingTruncation) return stop('pending_history_truncation', { detail: 'history_truncation_pending' });
  if (input.identity.mismatch) return stop('identity_mismatch', { detail: 'identity_or_hash_mismatch' });
  if (input.external.unauthorizedPaths) return stop('external_path_unauthorized', { detail: 'external_path_not_authorized' });
  if (input.protected.protectedTarget) return stop('protected_target', { detail: 'protected_target_l2' });
  if (input.drafts.stopGate === 'hard') return stop('draft_hard_gate', { detail: 'draft_hard_gate' });

  // 4. 终态与预算：任务已经完成就没有下一轮；预算跨恢复不可重置。
  if (input.task.terminal) return stop('task_complete', { detail: 'task_terminal' });
  if (input.budget.exhausted) return stop('budget_exhausted', { detail: input.budget.detail ?? 'task_budget_exhausted' });

  // 5. 模型自己的声明：缺信息/需要决策，或按用户要求停在此处（已在上方判定）。
  if (input.model?.needsUserInput) {
    return stop('model_needs_user_input', { detail: input.model.missing ?? 'model_requires_decision', manual: true });
  }

  // 6. 副作用没有真正发生：说清楚是没派发还是失败了，都能人工处理。
  if (input.effect.terminal === 'not_dispatched') {
    return stop('command_not_dispatched', { detail: input.effect.reason ?? 'not_dispatched', manual: true });
  }
  if (input.effect.terminal === 'failed') {
    return stop('side_effect_failed', { detail: input.effect.reason ?? 'apply_or_execution_failed', manual: true });
  }
  // 同一文件第二次 base 冲突：有界重生已用尽，转人工，不进入无限重生。
  if (input.drafts.conflictPhase === 'conflict_again') {
    return stop('draft_conflict_again', { detail: 'conflict_regeneration_exhausted', manual: true });
  }

  // 7. 重启后的已派发未结算 claim：fail-closed，不重复派发。
  if (input.continuation.claimDispatchedAt && !input.continuation.claimSettled) {
    return stop('claim_unsettled_after_restart', { detail: 'claim_dispatched_not_settled', manual: true });
  }

  // 8. 有界性来自「无进展」而不是成功次数：签名变化即视为还在推进。
  const signatureChanged = input.continuation.signature !== input.continuation.lastSignature;
  const noProgress = signatureChanged ? 0 : input.continuation.noProgressCount + 1;
  if (!signatureChanged && noProgress > input.continuation.maxNoProgress) {
    return stop('no_progress_limit', {
      detail: `no_progress:${noProgress}/${input.continuation.maxNoProgress}`,
      manual: true
    });
  }

  // 9. 等待类：写租约/交互槽/进行中的写入。预算用尽才升级为停止。
  if (input.slot.waitBudgetExhausted || input.drafts.stopGate === 'stall') {
    return stop('wait_budget_exhausted', { detail: 'wait_budget_spent', manual: true });
  }
  if (input.slot.writeLeaseHeld) return proceed('wait_for_lease', 'retry', 'write_lease_held');
  if (input.slot.interactionSlotFree) {
    // 槽位空闲是本判定继续的前提；不空闲时先看是不是本会话自己的后台运行。
    if (input.slot.backgroundRunLive) return proceed('wait_for_slot', 'retry', 'background_run_live');
  } else {
    return proceed('wait_for_slot', 'retry', input.slot.backgroundRunLive ? 'background_run_live' : 'interaction_slot_held');
  }

  // 10. 跨会话：不向用户正在看的会话插入内容，也不抢占它的交互槽。
  if (input.sessionId !== input.viewedSessionId) return defer('side_effect_in_other_session');

  // 11. 推进：只有真实落盘的终态才产生下一轮。
  if (input.validation.needsRepair) return proceed('validation_needs_repair', 'model_turn', 'validation_failed');
  switch (input.effect.terminal) {
    case 'applied':
      return proceed('side_effect_landed', 'model_turn', input.drafts.conflictPhase === 'regenerated_once'
        ? 'conflict_regenerated_once' : 'change_set_applied');
    case 'command_completed':
      return proceed('command_completed', 'model_turn', 'draft_run_completed');
    case 'pending':
      return proceed('wait_for_write', 'retry', 'write_in_flight');
    default:
      return stop('nothing_to_continue', { detail: 'no_side_effect_to_continue' });
  }
}