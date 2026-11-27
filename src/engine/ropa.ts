import { ROPA_BY_ID, ROPA_QUESTIONS, ROPA_SECTIONS, ROPA_TEMPLATE_VERSION } from "../catalog/ropa-questions.ts";
import type { AnswerMap, AnswerValue, Option, Question, RecordType } from "../types.ts";
import { isVisible } from "./conditions.ts";

export interface QuestionOverride {
  question_id: string;
  hidden: boolean;
  text_override: string | null;
  extra_options: Option[] | null;
}

export interface CustomQuestion {
  question_id: string;
  section: string;
  text: string;
  help: string | null;
  type: Question["type"];
  options: Option[] | null;
  maps_to: string | null;
  sort_order: number;
}

/** Template + the organisation's customisations = the questionnaire this organisation actually answers. */
export function resolveQuestions(overrides: QuestionOverride[], custom: CustomQuestion[]): Question[] {
  const byId = new Map(overrides.map((o) => [o.question_id, o]));
  const base = ROPA_QUESTIONS.filter((q) => !byId.get(q.id)?.hidden).map((q) => {
    const o = byId.get(q.id);
    if (!o) return q;
    return {
      ...q,
      text: o.text_override?.trim() || q.text,
      options: o.extra_options?.length ? [...(q.options ?? []), ...o.extra_options] : q.options,
    };
  });

  const extra: Question[] = [...custom]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((c) => ({
      id: c.question_id,
      layer: "ROPA" as const,
      section: c.section,
      text: c.text,
      help: c.help ?? undefined,
      type: c.type,
      options: c.options ?? undefined,
      feeds_rules: [],
      volatility: "annual" as const,
      maps_to: c.maps_to ?? undefined,
      custom: true,
    }));

  // Keep template order, then append each section's custom questions after it.
  const ordered: Question[] = [];
  for (const section of ROPA_SECTIONS) {
    ordered.push(...base.filter((q) => q.section === section.id));
    ordered.push(...extra.filter((q) => q.section === section.id));
  }
  ordered.push(...extra.filter((q) => !ROPA_SECTIONS.some((s) => s.id === q.section)));
  return ordered;
}

export function visibleQuestions(questions: Question[], answers: AnswerMap): Question[] {
  return questions.filter((q) => isVisible(q.show_if, answers));
}

/** Answers keyed by question id become a record keyed by ROPA field, with anything unmapped kept as extra. */
export function deriveFields(questions: Question[], answers: AnswerMap) {
  const fields: Record<string, AnswerValue> = {};
  const extra: Record<string, { question: string; value: AnswerValue }> = {};
  for (const q of questions) {
    const a = answers[q.id];
    if (!a || a.unknown || a.value === null) continue;
    if (q.maps_to) fields[q.maps_to] = a.value;
    else extra[q.id] = { question: q.text, value: a.value };
  }
  return { fields, extra };
}

export interface Completeness {
  complete: boolean;
  missing: { question_id: string; text: string; section: string }[];
  answered: number;
  visible: number;
}

/** A record can only be submitted when the fields its record type requires are answered. */
export function checkCompleteness(questions: Question[], answers: AnswerMap, recordType: RecordType): Completeness {
  // Until someone confirms the role, hold the record to the stricter controller standard.
  const effective: RecordType = recordType === "unknown" ? "controller" : recordType;
  const visible = visibleQuestions(questions, answers);
  const missing = visible
    .filter((q) => q.required_for?.includes(effective))
    .filter((q) => {
      const a = answers[q.id];
      if (!a || a.unknown || a.value === null) return true;
      if (Array.isArray(a.value)) return a.value.length === 0;
      return String(a.value).trim() === "";
    })
    .map((q) => ({ question_id: q.id, text: q.text, section: q.section }));

  const answered = visible.filter((q) => {
    const a = answers[q.id];
    return a && !a.unknown && a.value !== null && (!Array.isArray(a.value) || a.value.length > 0);
  }).length;

  return { complete: missing.length === 0, missing, answered, visible: visible.length };
}

export interface RegisterIssue {
  activity_ref: string;
  activity_name: string;
  severity: "high" | "medium" | "low";
  issue: string;
}

/**
 * Deterministic register checks. These are the ones with a clear right answer; the model review
 * in src/llm/ropa-tasks.ts handles everything that needs judgement.
 */
export function checkRegister(
  activities: { ref: string; name: string; record_type: RecordType; fields: Record<string, AnswerValue> }[],
): RegisterIssue[] {
  const issues: RegisterIssue[] = [];
  const add = (a: { ref: string; name: string }, severity: RegisterIssue["severity"], issue: string) =>
    issues.push({ activity_ref: a.ref, activity_name: a.name, severity, issue });

  for (const a of activities) {
    const f = a.fields;
    const arr = (k: string) => (Array.isArray(f[k]) ? (f[k] as string[]) : []);
    const str = (k: string) => (typeof f[k] === "string" ? (f[k] as string) : "");

    if (a.record_type === "processor" && !str("controller_name").trim()) {
      add(a, "high", "Processor record with no controller named — GDPR Art. 30(2) requires each controller to be identified.");
    }
    if (arr("lawful_basis").includes("consent") && !str("consent_withdrawal").trim()) {
      add(a, "high", "Relies on consent but records no withdrawal mechanism.");
    }
    if (str("cross_border") === "yes" && (arr("transfer_mechanism").length === 0 || arr("transfer_mechanism").includes("none_yet"))) {
      add(a, "high", "Cross-border transfer with no transfer mechanism recorded.");
    }
    if (arr("special_categories").filter((s) => s !== "none").length && !str("special_category_condition").trim()) {
      add(a, "high", "Special category data with no Art. 9 condition recorded.");
    }
    const retention = str("retention_period").toLowerCase();
    if (retention && /indefinite|forever|permanent|as long as necessary|not defined|n\/?a/.test(retention)) {
      add(a, "medium", `Retention recorded as "${str("retention_period")}", which is not a period a reader can act on.`);
    }
    if (str("children_data") === "yes" && !arr("data_subject_categories").includes("children")) {
      add(a, "low", "Children's data is processed but children are not listed as a data subject category.");
    }
    if (str("automated_decisions") === "yes" && str("dpia_status") === "not_required") {
      add(a, "medium", "Solely automated decisions with legal effect, yet the DPIA is marked not required.");
    }
    if (str("dpia_status") === "required_not_done") {
      add(a, "medium", "DPIA identified as required but not started.");
    }
  }
  return issues;
}

/** Flags a data category that the ROPA records but the assessment's Layer A answers deny. */
export function contradictionsWithLayerA(
  registerCategories: string[],
  layerADataTypes: string[],
): string[] {
  const map: Record<string, string> = {
    health: "health", biometric: "biometric", payment_card: "card",
    government_id: "gov_id", financial: "financial",
  };
  return Object.entries(map)
    .filter(([ropaCat, layerA]) => registerCategories.includes(ropaCat) && !layerADataTypes.includes(layerA))
    .map(([ropaCat]) => ropaCat);
}

export { ROPA_SECTIONS, ROPA_TEMPLATE_VERSION, ROPA_BY_ID };
