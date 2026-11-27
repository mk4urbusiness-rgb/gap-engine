import { FRAMEWORK_BY_ID } from "./catalog/frameworks.ts";
import { LAYER_B_BY_ID } from "./catalog/modulators.ts";
import { LAYER_A_BY_ID } from "./catalog/questions.ts";
import { rbiInstruments } from "./catalog/rbi.ts";
import * as store from "./db.ts";
import { runApplicability, visibleLayerA } from "./engine/applicability.ts";
import { CATALOGS, modulate } from "./engine/modulation.ts";
import { hashInput } from "./llm/client.ts";
import { registerEvidence } from "./ropa-service.ts";
import { orgOfAssessment } from "./store/ropa.ts";
import { VOLATILITY_DAYS, type AnswerMap, type ApplicabilityStatus, type Determination } from "./types.ts";

export interface EffectiveDetermination extends Determination {
  engine_status: ApplicabilityStatus;
  override: store.OverrideRow | null;
  override_history: store.OverrideRow[];
  in_scope: boolean;
  has_catalog: boolean;
}

export function staleQuestions(answers: AnswerMap): string[] {
  const nowMs = Date.now();
  return Object.values(answers).filter((a) => {
    const q = LAYER_A_BY_ID[a.question_id] ?? LAYER_B_BY_ID[a.question_id];
    const days = q ? VOLATILITY_DAYS[q.volatility] : null;
    return days !== null && nowMs - Date.parse(a.updated_at) > days * 86_400_000;
  }).map((a) => a.question_id);
}

export function applicabilityState(assessmentId: number) {
  const answers = store.getAnswers(assessmentId);
  const { determinations, notes } = runApplicability(answers);
  const overrides = store.getOverrides(assessmentId);
  const scope = store.getScope(assessmentId);
  const effective: EffectiveDetermination[] = determinations.map((d) => {
    const history = overrides.filter((o) => o.framework_id === d.framework_id);
    const override = history.at(-1) ?? null;
    const status = (override?.new_status as ApplicabilityStatus | undefined) ?? d.status;
    const defaultScope = status === "applicable" || status === "likely_applicable";
    return {
      ...d,
      status,
      engine_status: d.status,
      override,
      override_history: history,
      in_scope: scope[d.framework_id] ?? defaultScope,
      has_catalog: FRAMEWORK_BY_ID[d.framework_id].has_catalog,
    };
  });
  const rbi = effective.find((d) => d.framework_id === "rbi");
  const rbi_instruments = rbi && rbi.status !== "not_applicable"
    ? rbiInstruments((rbi.derived.entity_types as string[] | undefined) ?? [], rbi.derived.sbr_layer as string | undefined)
    : [];
  const reviewInput = { answers: stripTimes(answers), determinations };
  const review = store.latestReview(assessmentId, "applicability");
  return {
    answers,
    determinations: effective,
    notes,
    rbi_instruments,
    review: review ? { ...review, stale: review.input_hash !== hashInput(reviewInput) } : null,
    reviewInput,
  };
}

export function stripTimes(answers: AnswerMap) {
  return Object.fromEntries(Object.entries(answers).map(([k, { updated_at: _t, ...rest }]) => [k, rest]));
}

export function frameworkState(assessmentId: number, frameworkId: string) {
  if (!CATALOGS[frameworkId]) return null;
  const answers = store.getAnswers(assessmentId);
  const result = modulate(frameworkId, answers, store.getExclusions(assessmentId, frameworkId), store.getCustomRequirements(assessmentId));
  const findings = store.getFindings(assessmentId, frameworkId);
  const review = store.latestReview(assessmentId, `modulation:${frameworkId}`);
  const reviewInput = { answers: stripTimes(answers), requirements: result.requirements.map((r) => [r.ref, r.status, r.in_assessment]) };
  const orgId = orgOfAssessment(assessmentId);
  return {
    framework: FRAMEWORK_BY_ID[frameworkId],
    answers,
    result,
    register_evidence: orgId ? (registerEvidence(orgId)[frameworkId] ?? {}) : {},
    findings,
    review: review ? { ...review, stale: review.input_hash !== hashInput(reviewInput) } : null,
    reviewInput,
  };
}

export function layerAState(assessmentId: number) {
  const answers = store.getAnswers(assessmentId);
  return {
    questions: visibleLayerA(answers),
    answers,
    suggestions: store.getSuggestions(assessmentId),
    stale: staleQuestions(answers),
    tasks: store.listTasks(assessmentId),
  };
}

export function orgContext(assessmentId: number): string {
  const a = store.getAssessment(assessmentId);
  const { determinations } = applicabilityState(assessmentId);
  const inScope = determinations.filter((d) => d.in_scope).map((d) => d.framework);
  return [
    a?.business_description ? `Business: ${a.business_description}` : "",
    a?.scope_statement ? `Assessment scope: ${a.scope_statement}` : "",
    `Frameworks in scope: ${inScope.join(", ") || "none"}`,
  ].filter(Boolean).join("\n");
}

export function report(assessmentId: number) {
  const assessment = store.getAssessment(assessmentId);
  const app = applicabilityState(assessmentId);
  const frameworks = app.determinations
    .filter((d) => d.in_scope && d.has_catalog)
    .map((d) => {
      const fs = frameworkState(assessmentId, d.framework_id)!;
      const byRef = new Map(fs.findings.map((f) => [f.ref, f]));
      const rows = fs.result.requirements.map((r) => {
        const f = byRef.get(r.ref);
        return {
          ref: r.ref, title: r.title, category: r.category, status: r.status, tier: r.tier, source: r.source,
          in_assessment: r.in_assessment, reason: r.reason,
          exclusion: r.exclusion ? { justification: r.exclusion.justification, approver: r.exclusion.approver, approval_date: r.exclusion.approval_date, review_date: r.exclusion.review_date } : null,
          finding: f ? {
            implementation_status: f.implementation_status, design_score: f.design_score, operating_score: f.operating_score,
            maturity: f.maturity, consultant_notes: f.consultant_notes,
          } : null,
        };
      });
      const live = rows.filter((r) => r.in_assessment);
      const assessed = live.filter((r) => r.finding?.implementation_status);
      const avg = (xs: (number | null | undefined)[]) => {
        const ns = xs.filter((x): x is number => typeof x === "number");
        return ns.length ? Math.round((ns.reduce((s, x) => s + x, 0) / ns.length) * 10) / 10 : null;
      };
      return {
        framework_id: d.framework_id, framework: d.framework, version: assessment?.framework_versions[d.framework_id] ?? d.version,
        saq: fs.result.saq ?? null,
        totals: {
          requirements: rows.length, in_assessment: live.length, assessed: assessed.length,
          implemented: assessed.filter((r) => r.finding?.implementation_status === "implemented").length,
          partial: assessed.filter((r) => r.finding?.implementation_status === "partially_implemented").length,
          not_implemented: assessed.filter((r) => r.finding?.implementation_status === "not_implemented").length,
          avg_design: avg(assessed.map((r) => r.finding?.design_score)),
          avg_operating: avg(assessed.map((r) => r.finding?.operating_score)),
        },
        requirements: rows,
      };
    });
  return {
    assessment,
    generated_at: new Date().toISOString(),
    applicability: app.determinations.map(({ override_history: _h, ...d }) => d),
    notes: app.notes,
    rbi_instruments: app.rbi_instruments,
    frameworks,
    open_tasks: (store.listTasks(assessmentId) as { status: string }[]).filter((t) => t.status === "open"),
  };
}
