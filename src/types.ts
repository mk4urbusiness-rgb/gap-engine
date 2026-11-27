export type AnswerValue = string | string[] | boolean | null;

export type Provenance = "manual" | "inferred" | "verified";

export interface Answer {
  question_id: string;
  value: AnswerValue;
  unknown: boolean;
  provenance: Provenance;
  note: string | null;
  updated_at: string;
}

export type AnswerMap = Record<string, Answer>;

export type Volatility = "static" | "annual" | "semiannual" | "quarterly";

export const VOLATILITY_DAYS: Record<Volatility, number | null> = {
  static: null,
  annual: 365,
  semiannual: 182,
  quarterly: 91,
};

export type QuestionType = "boolean" | "single" | "multi" | "text";

export interface Option {
  value: string;
  label: string;
  group?: string;
  exclusive?: boolean;
}

/** Condition over answers. Evaluated with three-valued logic: an unanswered or "I don't know" input yields "unknown". */
export type Cond =
  | { q: string; eq: string | boolean }
  | { q: string; in: string[] }
  | { q: string; includesAny: string[] }
  | { all: Cond[] }
  | { any: Cond[] }
  | { not: Cond };

export interface Question {
  id: string;
  layer: "A" | "B" | "ROPA";
  section: string;
  text: string;
  help?: string;
  type: QuestionType;
  options?: Option[];
  /** Layer A: applicability rule ids this question feeds. */
  feeds_rules: string[];
  /** Layer B: framework and requirement refs this question modulates. */
  framework?: string;
  affects?: string[];
  show_if?: Cond;
  volatility: Volatility;
  evidence_prompt?: string;
  /** ROPA: the record field this answer populates. Unmapped answers are kept as extra detail. */
  maps_to?: string;
  /** ROPA: record types that cannot be submitted without this answer. */
  required_for?: RecordType[];
  /** ROPA: true when the question came from an organisation's own customisation. */
  custom?: boolean;
}

export type RecordType = "controller" | "processor" | "joint_controller" | "unknown";

export type ActivityStatus =
  | "draft" | "assigned" | "in_progress" | "submitted" | "flow_mapping" | "evaluation" | "approved" | "signed" | "needs_update";

/** "reviewer" survives only on links created before the evaluation stage existed. */
export type AssignmentRole = "process_owner" | "reviewer" | "signing_authority";

export type ResidencyOutcome =
  | "allowed" | "allowed_with_safeguards" | "restricted" | "prohibited" | "undetermined";

export interface ResidencyResult {
  regime: string;
  outcome: ResidencyOutcome;
  required_mechanisms: string[];
  tia_required: boolean;
  rationale: string;
  citations: string[];
  confidence: "high" | "medium" | "low";
  requires_human_review: boolean;
}

export type Driver = "legal" | "regulatory" | "contractual" | "voluntary";

export interface Framework {
  id: string;
  name: string;
  version: string;
  driver: Driver;
  /** Determinations about law applicability carry a mandatory counsel-review flag. */
  legal_applicability: boolean;
  has_catalog: boolean;
}

export type ApplicabilityStatus = "applicable" | "likely_applicable" | "not_applicable" | "undetermined";

export interface Trigger {
  question_id: string;
  question: string;
  answer: string;
}

export interface Determination {
  framework_id: string;
  framework: string;
  version: string;
  status: ApplicabilityStatus;
  obligation: "mandatory" | "contractual" | "voluntary" | "none";
  basis: string;
  triggered_by: Trigger[];
  derived: Record<string, string | number | boolean | string[]>;
  confidence: "high" | "medium" | "low";
  requires_human_review: boolean;
  review_reason: string | null;
  rationale: string;
  open_inputs: string[];
}

export type RequirementStatus = "mandatory" | "conditional_active" | "conditional_inactive" | "optional";
export type ExclusionTier = "locked" | "justification_required" | "freely_optional";

export interface Requirement {
  framework_id: string;
  ref: string;
  title: string;
  category: string;
  tier: ExclusionTier;
  base: RequirementStatus;
}

export interface RequirementApplicability extends Requirement {
  status: RequirementStatus;
  reason: string;
  triggered_by: Trigger[];
  source: "native" | "custom";
  excluded: boolean;
  exclusion?: ExclusionRecord;
  elected?: boolean;
  in_assessment: boolean;
}

export interface ExclusionRecord {
  id: number;
  justification: string;
  approver: string;
  approval_date: string;
  review_date: string;
  llm_verdict: string | null;
  created_by: string;
  created_at: string;
}
