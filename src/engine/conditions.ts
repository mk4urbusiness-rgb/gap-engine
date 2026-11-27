import type { AnswerMap, Cond } from "../types.ts";

export type Tri = true | false | "unknown";

/**
 * Three-valued evaluation. An explicit "I don't know" answer yields "unknown".
 * An unanswered question yields "unknown" too, unless `unansweredIsFalse` is set.
 */
export function evalCond(cond: Cond, answers: AnswerMap, unansweredIsFalse = false): Tri {
  if ("all" in cond) {
    const rs = cond.all.map((c) => evalCond(c, answers, unansweredIsFalse));
    if (rs.includes(false)) return false;
    return rs.includes("unknown") ? "unknown" : true;
  }
  if ("any" in cond) {
    const rs = cond.any.map((c) => evalCond(c, answers, unansweredIsFalse));
    if (rs.includes(true)) return true;
    return rs.includes("unknown") ? "unknown" : false;
  }
  if ("not" in cond) {
    const r = evalCond(cond.not, answers, unansweredIsFalse);
    return r === "unknown" ? "unknown" : !r;
  }
  const a = answers[cond.q];
  if (!a || (a.value === null && !a.unknown)) return unansweredIsFalse ? false : "unknown";
  if (a.unknown) return "unknown";
  const v = a.value;
  if ("eq" in cond) return v === cond.eq;
  if ("in" in cond) return typeof v === "string" && cond.in.includes(v);
  const arr = Array.isArray(v) ? v : [String(v)];
  return cond.includesAny.some((x) => arr.includes(x));
}

/** Follow-ups appear once the parent is answered, and stay visible when the parent is "I don't know". */
export function isVisible(cond: Cond | undefined, answers: AnswerMap): boolean {
  return cond === undefined || evalCond(cond, answers, true) !== false;
}
