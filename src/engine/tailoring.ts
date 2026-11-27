import type { RequirementApplicability } from "../types.ts";

export const MIN_JUSTIFICATION_LENGTH = 80;

const LAZY = /^\s*(n\/?a|na|none|not (relevant|applicable)|irrelevant|does not apply|no|-+)\s*[.!]?\s*$/i;

export interface ExclusionInput {
  justification: string;
  approver: string;
  approval_date: string;
  review_date: string;
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** Deterministic gate; the LLM check runs only after this passes. */
export function validateExclusion(req: RequirementApplicability | undefined, input: ExclusionInput, actor: string): string[] {
  if (!req) return ["Unknown requirement."];
  const errors: string[] = [];
  if (req.tier === "locked" || req.status === "mandatory") {
    errors.push(`${req.ref} is locked and cannot be excluded. Excluding it would be a major nonconformity.`);
  }
  if (req.tier === "freely_optional" || req.status === "optional") {
    errors.push(`${req.ref} is optional; un-elect it in the framework questions instead of excluding it.`);
  }
  if (req.status === "conditional_inactive") {
    errors.push(`${req.ref} is already inactive from the questionnaire answers; no exclusion is needed.`);
  }
  const j = input.justification?.trim() ?? "";
  if (LAZY.test(j)) errors.push("Justification like \"N/A\" or \"not relevant\" is not accepted. State the specific facts that make the requirement inapplicable.");
  else if (j.length < MIN_JUSTIFICATION_LENGTH) errors.push(`Justification must be at least ${MIN_JUSTIFICATION_LENGTH} characters and explain why the requirement does not apply.`);
  const approver = input.approver?.trim() ?? "";
  if (!approver) errors.push("A named approver with authority is required.");
  else if (approver.toLowerCase() === actor.trim().toLowerCase()) errors.push("The approver must be a person with authority at the client, not the person recording the exclusion.");
  if (!isDate(input.approval_date)) errors.push("Approval date must be YYYY-MM-DD.");
  if (!isDate(input.review_date)) errors.push("Review date must be YYYY-MM-DD.");
  if (isDate(input.approval_date) && isDate(input.review_date) && input.review_date <= input.approval_date) {
    errors.push("Review date must be after the approval date.");
  }
  return errors;
}
