import { ROPA_SECTIONS, ROPA_TEMPLATE_VERSION } from "./catalog/ropa-questions.ts";
import { countryName } from "./catalog/countries.ts";
import * as store from "./db.ts";
import { checkCompleteness, checkRegister, contradictionsWithLayerA, deriveFields, resolveQuestions, visibleQuestions } from "./engine/ropa.ts";
import { assessFlow, type ResidencyAssessment } from "./engine/residency.ts";
import { signatureStale } from "./engine/workflow.ts";
import { screenDpia } from "./engine/dpia.ts";
import { approvalBlockers } from "./engine/evaluation.ts";
import { runApplicability } from "./engine/applicability.ts";
import { hashInput } from "./llm/client.ts";
import * as evaluation from "./store/evaluation.ts";
import { departmentTree, getDepartment } from "./store/org-structure.ts";
import * as ropa from "./store/ropa.ts";
import type { AnswerMap, AnswerValue, Question, RecordType } from "./types.ts";

/** The organisation's effective questionnaire: template plus its own customisations. */
export function questionsFor(orgId: number): Question[] {
  const questions = resolveQuestions(ropa.getOverrides(orgId), ropa.getCustomQuestions(orgId));
  // The department question answers from the organisation's own tree, so the answer and the
  // activity's placement are the same thing rather than two values that drift apart.
  const subDepartments = departmentTree(orgId).flatMap((d) =>
    d.children.map((c) => ({ value: `dept:${c.id}`, label: `${d.name} / ${c.name}` })));
  return questions.map((q) => (q.id === "ropa_department" && subDepartments.length ? { ...q, options: subDepartments } : q));
}

/** Licences and declared data types come from the organisation's most recent assessment. */
export function layerAProfile(orgId: number): { licences: string[]; dataTypes: string[]; assessmentId: number | null } {
  const latest = ropa.assessmentsForOrg(orgId)[0];
  if (!latest) return { licences: [], dataTypes: [], assessmentId: null };
  const answers = store.getAnswers(latest.id);
  const arr = (id: string) => {
    const v = answers[id]?.value;
    return Array.isArray(v) ? v : [];
  };
  return { licences: arr("a2_licences"), dataTypes: arr("a3_data_types"), assessmentId: latest.id };
}

/** GDPR and DPDP position from the organisation's latest assessment, for DPIA screening. */
export function regulatoryProfile(orgId: number) {
  const latest = ropa.assessmentsForOrg(orgId)[0];
  if (!latest) return { gdprApplies: false, dpdp: { applies: false, sdf: "unknown" as const } };
  const answers = store.getAnswers(latest.id);
  const { determinations } = runApplicability(answers);
  const status = (id: string) => determinations.find((d) => d.framework_id === id)?.status;
  const live = (s: string | undefined) => s === "applicable" || s === "likely_applicable";
  const sdfAnswer = answers.dpdp_sdf?.value;
  const sdf = sdfAnswer === "notified" || sdfAnswer === "likely" || sdfAnswer === "no" ? sdfAnswer : "unknown";
  return { gdprApplies: live(status("gdpr")), dpdp: { applies: live(status("dpdp")), sdf: sdf as "notified" | "likely" | "no" | "unknown" } };
}

const personName = (id: number | null) => (id ? ropa.getPerson(id) : null);

export function activityState(activityId: number) {
  const activity = ropa.getActivity(activityId);
  if (!activity) return null;
  const orgId = activity.organisation_id;
  const questions = questionsFor(orgId);
  const visible = visibleQuestions(questions, activity.answers);
  const { fields, extra } = deriveFields(questions, activity.answers);
  const completeness = checkCompleteness(questions, activity.answers, activity.record_type);
  const signoffs = ropa.listSignoffs(activityId);
  const hash = ropa.currentHash(activityId);

  const flows = flowsState(orgId).filter((f) => f.flow.activity_id === activityId);
  const flowSummary = flows.map((f) => ({
    id: f.flow.id, name: f.flow.name, source: f.source, destination: f.destination,
    route: `${f.flow.origin_country} → ${f.flow.destination_country}`, data_categories: f.flow.data_categories,
    cross_border: f.residency.cross_border, outcome: f.residency.overall, tia_required: f.residency.tia_required,
    tia_status: f.tia?.status ?? null, tia_has_conclusion: !!f.tia?.conclusion?.trim(),
  }));
  const risks = evaluation.listRisks(activityId).map((r) => ({
    ...r, score: evaluation.riskScore(r), band: evaluation.riskBand(evaluation.riskScore(r)),
  }));
  const findings = evaluation.listFindings(activityId);

  const dpia = screenDpia({
    fields,
    flows: flowSummary.map((f) => ({ cross_border: f.cross_border, data_categories: f.data_categories })),
    ...regulatoryProfile(orgId),
  });
  const approval = approvalBlockers({
    record_type: activity.record_type,
    complete: completeness.complete,
    missing: completeness.missing.length,
    dpia_decision: activity.dpia_decision,
    flows: flowSummary,
    risks: risks.map((r) => ({ status: r.status, score: r.score })),
    findings,
  });

  const department = activity.department_id ? getDepartment(activity.department_id) : null;
  const parent = department?.parent_id ? getDepartment(department.parent_id) : null;
  const review = store.latestOrgReview(orgId, `ropa_activity_review:${activityId}`);

  return {
    activity,
    sections: ROPA_SECTIONS,
    questions: visible,
    fields,
    extra,
    completeness,
    department: department ? { id: department.id, name: department.name, parent: parent?.name ?? null, hod_name: department.hod_name, hod_person_id: department.hod_person_id } : null,
    signing_authority: personName(activity.signing_authority_person_id),
    assignments: ropa.listAssignments(activityId),
    signoffs,
    signature_stale: signatureStale(signoffs[0]?.version_hash ?? null, hash),
    current_hash: hash,
    versions: ropa.listVersions(activityId),
    assets: ropa.assetsForActivity(activityId),
    third_parties: ropa.thirdPartiesForActivity(activityId),
    flows: flowSummary,
    risks,
    findings,
    dpia: {
      screening: dpia,
      decision: activity.dpia_decision,
      note: activity.dpia_decision_note,
      decided_by: activity.dpia_decided_by,
      decided_at: activity.dpia_decided_at,
    },
    approval,
    review: review ? { ...review.output, model: review.model, created_at: review.created_at, stale: review.input_hash !== activityReviewHash(activityId) } : null,
    template_version: ROPA_TEMPLATE_VERSION,
  };
}

/** What the per-activity review was computed from; a different hash means the review is stale. */
export function activityReviewHash(activityId: number) {
  const a = ropa.getActivity(activityId)!;
  return hashInput({
    answers: a.answers, record_type: a.record_type, dpia: a.dpia_decision,
    flows: ropa.listFlows(a.organisation_id).filter((f) => f.activity_id === activityId).map((f) => [f.id, f.destination_country, f.data_categories]),
    risks: evaluation.listRisks(activityId).map((r) => [r.id, r.status, r.likelihood, r.impact]),
  });
}

export function registerState(orgId: number) {
  const questions = questionsFor(orgId);
  const activities = ropa.listActivities(orgId).map((a) => {
    const { fields } = deriveFields(questions, a.answers);
    const completeness = checkCompleteness(questions, a.answers, a.record_type);
    const signoffs = ropa.listSignoffs(a.id);
    return {
      id: a.id, ref: a.ref, name: a.name, department: a.department,
      department_id: (a as unknown as { department_id: number | null }).department_id ?? null, record_type: a.record_type,
      status: a.status, version: a.version, updated_at: a.updated_at, review_due: a.review_due,
      fields, completeness,
      signed: signoffs.length > 0,
      signature_stale: signatureStale(signoffs[0]?.version_hash ?? null, ropa.currentHash(a.id)),
      assignments: ropa.listAssignments(a.id).filter((x) => !x.revoked_at).length,
    };
  });

  const issues = checkRegister(activities.map((a) => ({ ref: a.ref, name: a.name, record_type: a.record_type as RecordType, fields: a.fields })));
  const categories = [...new Set(activities.flatMap((a) => (Array.isArray(a.fields.data_categories) ? (a.fields.data_categories as string[]) : [])))];
  const profile = layerAProfile(orgId);
  const review = store.latestOrgReview(orgId, "ropa_register");

  return {
    activities,
    issues,
    contradictions: contradictionsWithLayerA(categories, profile.dataTypes),
    assessment_id: profile.assessmentId,
    review: review?.output ?? null,
    review_meta: review ? { model: review.model, created_at: review.created_at } : null,
  };
}

export interface FlowView {
  flow: ropa.FlowRow;
  source: string;
  destination: string;
  activity: { id: number; ref: string; name: string } | null;
  residency: ResidencyAssessment;
  tia: ropa.TiaRow | null;
}

export function flowsState(orgId: number): FlowView[] {
  const assets = new Map(ropa.listAssets(orgId).map((a) => [a.id, a]));
  const parties = new Map(ropa.listThirdParties(orgId).map((t) => [t.id, t]));
  const activities = new Map(ropa.listActivities(orgId).map((a) => [a.id, a]));
  const { licences } = layerAProfile(orgId);

  return ropa.listFlows(orgId).map((flow) => {
    const activity = flow.activity_id ? activities.get(flow.activity_id) : undefined;
    return {
      flow,
      source: flow.source_asset_id ? assets.get(flow.source_asset_id)?.name ?? "Unknown asset" : "External source",
      destination: flow.destination_asset_id
        ? assets.get(flow.destination_asset_id)?.name ?? "Unknown asset"
        : flow.destination_third_party_id
          ? parties.get(flow.destination_third_party_id)?.name ?? "Unknown third party"
          : "External recipient",
      activity: activity ? { id: activity.id, ref: activity.ref, name: activity.name } : null,
      residency: assessFlow({
        origin_country: flow.origin_country,
        destination_country: flow.destination_country,
        data_categories: flow.data_categories,
        transfer_mechanism: flow.transfer_mechanism,
        licences,
      }),
      tia: ropa.getTia(flow.id),
    };
  });
}

export function orgContext(orgId: number): string {
  const org = ropa.getOrganisation(orgId);
  const profile = layerAProfile(orgId);
  const assessment = profile.assessmentId ? store.getAssessment(profile.assessmentId) : null;
  const assets = ropa.listAssets(orgId);
  return [
    org ? `Organisation: ${org.name}${org.country ? ` (${countryName(org.country)})` : ""}` : "",
    assessment?.business_description ? `Business: ${assessment.business_description}` : "",
    profile.licences.length ? `Licences: ${profile.licences.join(", ")}` : "",
    assets.length ? `Known systems: ${assets.slice(0, 20).map((a) => `${a.name} (${a.kind}${a.country ? `, ${a.country}` : ""})`).join("; ")}` : "",
  ].filter(Boolean).join("\n");
}

/** Art. 30 register, shaped for export. */
export function art30Register(orgId: number) {
  const org = ropa.getOrganisation(orgId);
  const questions = questionsFor(orgId);
  const activities = ropa.listActivities(orgId).map((a) => {
    const { fields, extra } = deriveFields(questions, a.answers);
    const signoffs = ropa.listSignoffs(a.id);
    const assets = ropa.assetsForActivity(a.id);
    const parties = ropa.thirdPartiesForActivity(a.id);
    return {
      ref: a.ref,
      name: a.name,
      department: a.department,
      record_type: a.record_type,
      status: a.status,
      version: a.version,
      article: a.record_type === "processor" ? "Art. 30(2)" : "Art. 30(1)",
      fields,
      extra,
      systems: assets.map((s) => ({ name: s.name, kind: s.kind, country: s.country })),
      third_parties: parties.map((p) => ({ name: p.name, role: p.role, country: p.country, dpa_in_place: !!p.dpa_in_place })),
      signed_by: signoffs[0] ? { name: signoffs[0].person_name, email: signoffs[0].person_email, at: signoffs[0].signed_at } : null,
      signature_stale: signatureStale(signoffs[0]?.version_hash ?? null, ropa.currentHash(a.id)),
    };
  });

  const flows = flowsState(orgId).map((f) => ({
    name: f.flow.name,
    from: f.source,
    to: f.destination,
    route: `${countryName(f.flow.origin_country)} → ${countryName(f.flow.destination_country)}`,
    data_categories: f.flow.data_categories,
    mechanism: f.flow.transfer_mechanism,
    outcome: f.residency.overall,
    tia_required: f.residency.tia_required,
    tia_status: f.tia?.status ?? null,
  }));

  return {
    organisation: org,
    generated_at: new Date().toISOString(),
    template_version: ROPA_TEMPLATE_VERSION,
    activities,
    flows,
    issues: registerState(orgId).issues,
  };
}

/** Flat rows for CSV, one line per activity, with list fields joined. */
export function art30Csv(orgId: number, onlyRefs?: string[]): string {
  const full = art30Register(orgId);
  const register = onlyRefs ? { ...full, activities: full.activities.filter((a) => onlyRefs.includes(a.ref)) } : full;
  const columns = [
    "ref", "name", "department", "article", "status", "purpose", "lawful_basis", "dpdp_basis",
    "data_subject_categories", "data_categories", "special_categories", "recipient_categories",
    "cross_border", "destination_countries", "transfer_mechanism", "retention_period",
    "retention_justification", "security_measures", "systems", "third_parties", "signed_by", "export_status",
  ];
  const cell = (v: AnswerValue | string | null | undefined): string => {
    const s = Array.isArray(v) ? v.join("; ") : v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = register.activities.map((a) => {
    const f = a.fields as Record<string, AnswerValue>;
    return [
      a.ref, a.name, a.department, a.article, a.status, f.purpose, f.lawful_basis, f.dpdp_basis,
      f.data_subject_categories, f.data_categories, f.special_categories, f.recipient_categories,
      f.cross_border, f.destination_countries, f.transfer_mechanism, f.retention_period,
      f.retention_justification, f.security_measures,
      a.systems.map((s) => s.name).join("; "),
      a.third_parties.map((t) => `${t.name} (${t.role})`).join("; "),
      a.signed_by ? `${a.signed_by.name} on ${a.signed_by.at.slice(0, 10)}` : "",
      // An export taken before sign-off must never be mistaken for the signed record.
      a.signed_by && !a.signature_stale ? "SIGNED" : a.signed_by ? "DRAFT - changed after signing" : "DRAFT - not signed",
    ].map(cell).join(",");
  });
  return [columns.join(","), ...rows].join("\n");
}

/** What a token holder is allowed to see: their activity, and nothing else about the organisation. */
export function assignmentView(token: string) {
  const resolved = ropa.resolveToken(token);
  if (!resolved.ok) return resolved;
  const a = resolved.assignment;
  const state = activityState(a.activity_id)!;
  const org = ropa.getOrganisation(a.organisation_id);
  return {
    ok: true as const,
    assignment: {
      id: a.id, role: a.role, due_date: a.due_date, status: a.status,
      person_name: a.person_name, person_email: a.person_email,
    },
    organisation_name: org?.name ?? "",
    activity: {
      id: state.activity.id, ref: state.activity.ref, name: state.activity.name,
      department: state.activity.department, record_type: state.activity.record_type, status: state.activity.status,
    },
    sections: state.sections,
    questions: state.questions,
    answers: state.activity.answers as AnswerMap,
    completeness: state.completeness,
    signoffs: state.signoffs.map((s) => ({ person_name: s.person_name, signed_at: s.signed_at })),
    // Only the designated signing authority's link can sign; other signing links see why.
    is_signing_authority: a.role === "signing_authority" && a.person_id === state.activity.signing_authority_person_id,
    signing_authority: state.signing_authority,
    // What the signer is putting their name to, and what the process owner must answer.
    evaluation: {
      dpia_decision: state.activity.dpia_decision,
      dpia_note: state.activity.dpia_decision_note,
      approved_by: state.activity.approved_by,
      approved_at: state.activity.approved_at,
      approval_comment: state.activity.approval_comment,
      flows: state.flows.map((f) => ({ name: f.name, route: f.route, outcome: f.outcome, tia_status: f.tia_status })),
      risks: state.risks.filter((r) => r.status === "accepted" || r.status === "closed")
        .map((r) => ({ title: r.title, score: r.score, band: r.band, treatment: r.treatment, treatment_plan: r.treatment_plan })),
    },
    findings: state.findings.map((f) => ({ id: f.id, severity: f.severity, text: f.text, status: f.status, response: f.response, created_at: f.created_at })),
  };
}

/**
 * What the register can evidence in a gap assessment. Keyed by framework and requirement ref, this is
 * why both modules live in one product: a signed ROPA is the natural evidence for Art. 30, and the
 * transfer assessments are the evidence for Chapter V and DPDP s.16.
 */
export function registerEvidence(orgId: number): Record<string, Record<string, { summary: string; detail: string; ready: boolean }>> {
  const state = registerState(orgId);
  const flows = flowsState(orgId);
  const total = state.activities.length;
  if (!total && !flows.length) return {};

  const signed = state.activities.filter((a) => a.signed && !a.signature_stale).length;
  const incomplete = state.activities.filter((a) => !a.completeness.complete).length;
  const highIssues = state.issues.filter((i) => i.severity === "high").length;

  const registerReady = total > 0 && incomplete === 0 && highIssues === 0;
  const registerSummary = `${total} activities, ${signed} signed`;
  const registerDetail = [
    `${total} processing activities recorded, ${signed} signed and current.`,
    incomplete ? `${incomplete} incomplete.` : "",
    highIssues ? `${highIssues} high-severity register issues open.` : "",
  ].filter(Boolean).join(" ");

  const crossBorder = flows.filter((f) => f.residency.cross_border);
  const needTia = crossBorder.filter((f) => f.residency.tia_required);
  const tiaApproved = needTia.filter((f) => f.tia?.status === "approved").length;
  const transferDetail = crossBorder.length
    ? `${crossBorder.length} cross-border flows, ${needTia.length} requiring a transfer impact assessment, ${tiaApproved} approved.`
    : "No cross-border flows recorded.";
  const transferReady = needTia.length === tiaApproved;

  const dpiaOutstanding = state.activities.filter((a) => {
    const f = a.fields as Record<string, unknown>;
    // An unanswered DPIA question is not the same as "screened, not required".
    return !f.dpia_status || f.dpia_status === "required_not_done" || f.dpia_status === "not_screened"
      || (f.automated_decisions === "yes" && f.dpia_status !== "completed");
  });

  const register = { summary: registerSummary, detail: registerDetail, ready: registerReady };
  const transfers = { summary: `${needTia.length} transfers need a TIA, ${tiaApproved} approved`, detail: transferDetail, ready: transferReady };

  return {
    gdpr: {
      "Art. 30": register,
      "Art. 44–49": transfers,
      "Art. 35": {
        summary: `${dpiaOutstanding.length} activities need DPIA attention`,
        detail: dpiaOutstanding.length
          ? `DPIA outstanding for: ${dpiaOutstanding.map((a) => a.ref).join(", ")}.`
          : "Every recorded activity has been screened for a DPIA.",
        ready: dpiaOutstanding.length === 0,
      },
    },
    dpdp: { "s.16": transfers, "s.8(4)": register },
    iso27001: { "A.5.34": register, "A.5.31": register },
    soc2: { "P4.2": register, "P1.1": register },
  };
}

/** The privacy team's view across the whole register. */
export function overview(orgId: number) {
  const activities = ropa.listActivities(orgId);
  const states = activities.map((a) => activityState(a.id)!);
  const count = <T,>(xs: T[], key: (x: T) => string) =>
    xs.reduce<Record<string, number>>((m, x) => ({ ...m, [key(x)]: (m[key(x)] ?? 0) + 1 }), {});
  const today = new Date().toISOString().slice(0, 10);
  const risks = evaluation.listOrgRisks(orgId).filter((r) => r.status === "accepted");
  const findings = evaluation.listOrgFindings(orgId);
  const flows = flowsState(orgId);

  return {
    total: activities.length,
    by_status: count(activities, (a) => a.status),
    unplaced: activities.filter((a) => !a.department_id).map((a) => ({ id: a.id, ref: a.ref, name: a.name })),
    role_unconfirmed: activities.filter((a) => a.record_type === "unknown").map((a) => ({ id: a.id, ref: a.ref, name: a.name })),
    dpia: {
      required_by_screening: states.filter((s) => s.dpia.screening.outcome === "required").map((s) => ({ id: s.activity.id, ref: s.activity.ref, name: s.activity.name, decision: s.dpia.decision })),
      undecided: states.filter((s) => !s.dpia.decision && ["evaluation", "approved", "signed"].includes(s.activity.status)).length,
    },
    tia: {
      needed: flows.filter((f) => f.residency.tia_required).length,
      with_conclusion: flows.filter((f) => f.residency.tia_required && f.tia?.conclusion?.trim()).length,
      approved: flows.filter((f) => f.residency.tia_required && f.tia?.status === "approved").length,
    },
    restricted_flows: flows.filter((f) => f.residency.overall === "restricted" || f.residency.overall === "prohibited")
      .map((f) => ({ id: f.flow.id, name: f.flow.name, route: `${f.flow.origin_country} → ${f.flow.destination_country}`, outcome: f.residency.overall })),
    risks: {
      by_band: count(risks, (r) => evaluation.riskBand(evaluation.riskScore(r))),
      high: risks.filter((r) => evaluation.riskScore(r) >= 15).map((r) => ({
        id: r.id, title: r.title, score: evaluation.riskScore(r),
        activity_ref: activities.find((a) => a.id === r.activity_id)?.ref ?? "",
      })),
    },
    findings: { open: findings.filter((f) => f.status !== "closed").length, items: findings.filter((f) => f.status !== "closed").slice(0, 20) },
    overdue_assignments: (ropa.openAssignments(orgId) as { due_date: string | null; status: string; ref: string; person_name: string; role: string }[])
      .filter((x) => x.due_date && x.due_date < today && x.status !== "done"),
    awaiting: {
      mapping: states.filter((s) => s.activity.status === "submitted").length,
      evaluation: states.filter((s) => s.activity.status === "flow_mapping" || s.activity.status === "evaluation").length,
      approval_ready: states.filter((s) => s.activity.status === "evaluation" && !s.approval.blockers.length).length,
      signature: states.filter((s) => s.activity.status === "approved").length,
    },
  };
}
