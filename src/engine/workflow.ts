import type { ActivityStatus, AssignmentRole } from "../types.ts";

export type WorkflowAction =
  | "assign" | "open" | "submit" | "start_mapping" | "finish_mapping"
  | "request_changes" | "approve" | "sign" | "reopen";

interface Transition {
  from: ActivityStatus[];
  to: ActivityStatus;
  /** Roles permitted to perform this from a link; console staff are checked by their own role. */
  roles?: AssignmentRole[];
  requires_complete?: boolean;
  /** A record whose controller/processor role is still "I don't know" cannot pass this step. */
  requires_known_role?: boolean;
}

/**
 * The process owner completes and submits; the privacy team maps data flows and evaluates;
 * the privacy manager approves; the signing authority signs.
 */
const TRANSITIONS: Record<WorkflowAction, Transition> = {
  assign: { from: ["draft", "needs_update"], to: "assigned" },
  open: { from: ["assigned"], to: "in_progress", roles: ["process_owner"] },
  submit: { from: ["draft", "assigned", "in_progress", "needs_update"], to: "submitted", roles: ["process_owner"], requires_complete: true },
  start_mapping: { from: ["submitted"], to: "flow_mapping" },
  finish_mapping: { from: ["flow_mapping"], to: "evaluation" },
  request_changes: { from: ["submitted", "flow_mapping", "evaluation", "approved"], to: "needs_update", roles: ["signing_authority", "reviewer"] },
  approve: { from: ["evaluation"], to: "approved", requires_complete: true, requires_known_role: true },
  sign: { from: ["approved"], to: "signed", roles: ["signing_authority"], requires_complete: true, requires_known_role: true },
  reopen: { from: ["signed", "approved"], to: "needs_update" },
};

export interface TransitionCheck {
  ok: boolean;
  to?: ActivityStatus;
  error?: string;
}

export function canTransition(
  action: WorkflowAction,
  current: ActivityStatus,
  opts: { role?: AssignmentRole; complete?: boolean; recordType?: string } = {},
): TransitionCheck {
  const t = TRANSITIONS[action];
  if (!t) return { ok: false, error: `Unknown action ${action}` };
  if (!t.from.includes(current)) {
    return { ok: false, error: `Cannot ${action.replace(/_/g, " ")} an activity that is ${current.replace(/_/g, " ")}.` };
  }
  if (opts.role && t.roles && !t.roles.includes(opts.role)) {
    return { ok: false, error: `The ${opts.role.replace(/_/g, " ")} role cannot ${action.replace(/_/g, " ")} this activity.` };
  }
  if (t.requires_complete && opts.complete === false) {
    return { ok: false, error: "Every required question must be answered first." };
  }
  if (t.requires_known_role && opts.recordType === "unknown") {
    return { ok: false, error: "Confirm whether this is a controller, processor or joint-controller record first." };
  }
  return { ok: true, to: t.to };
}

export const isOverdue = (dueDate: string | null, status: string) =>
  !!dueDate && status !== "done" && dueDate < new Date().toISOString().slice(0, 10);

/** A signed record whose content changed afterwards is no longer covered by that signature. */
export const signatureStale = (signedHash: string | null, currentHash: string) =>
  !!signedHash && signedHash !== currentHash;
