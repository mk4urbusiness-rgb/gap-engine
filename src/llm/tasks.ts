import { z } from "zod";
import { LAYER_B_BY_ID } from "../catalog/modulators.ts";
import { LAYER_A, LAYER_A_BY_ID } from "../catalog/questions.ts";
import { formatAnswer } from "../engine/applicability.ts";
import type { ModulationResult } from "../engine/modulation.ts";
import type { AnswerMap, AnswerValue, Determination, Requirement } from "../types.ts";
import { clientInput, structured } from "./client.ts";

const Confidence = z.enum(["high", "medium", "low"]);

function answersBlock(answers: AnswerMap, onlyIds?: string[]): string {
  return Object.values(answers)
    .filter((a) => !onlyIds || onlyIds.includes(a.question_id))
    .map((a) => {
      const q = LAYER_A_BY_ID[a.question_id] ?? LAYER_B_BY_ID[a.question_id];
      const answer = a.unknown ? "I don't know" : formatAnswer(q, a.value);
      return `- [${a.question_id}] ${q?.text ?? a.question_id}\n  Answer: ${answer} (provenance: ${a.provenance})${a.note ? `\n  Note: ${a.note}` : ""}`;
    })
    .join("\n");
}

// ---------- 1. Pre-fill Layer A from a business description ----------
const PrefillSchema = z.object({
  suggestions: z.array(z.object({
    question_id: z.string(),
    values: z.array(z.string()).describe("Option values. One entry for single-choice questions, one or more for multi-choice. Empty for text questions."),
    text_value: z.string().nullable().describe("Only for text questions."),
    rationale: z.string().describe("Quote or paraphrase the part of the description this is based on."),
    confidence: Confidence,
  })),
});

export async function prefillFromDescription(description: string) {
  const catalog = LAYER_A.map((q) => ({
    id: q.id, text: q.text, type: q.type,
    options: q.options?.map((o) => o.value + (o.exclusive ? " (exclusive)" : "")),
  }));
  const { data, model } = await structured({
    effort: "medium",
    label: "layer_a_prefill",
    schema: PrefillSchema,
    task: `Task: pre-fill an applicability questionnaire from a free-text company description.
Only suggest an answer when the description supports it directly or by strong implication. Omit questions you cannot infer — a missing suggestion is better than a guess.
Use only the listed option values. Every suggestion will be confirmed by a human, so explain each one briefly.

Questionnaire:
${JSON.stringify(catalog)}`,
    input: clientInput("company description", description),
  });
  const valid = data.suggestions.flatMap((s) => {
    const q = LAYER_A.find((x) => x.id === s.question_id);
    if (!q) return [];
    const allowed = new Set(q.options?.map((o) => o.value));
    let value: AnswerValue;
    if (q.type === "text") {
      if (!s.text_value) return [];
      value = s.text_value;
    } else {
      const vs = s.values.filter((v) => allowed.has(v));
      if (!vs.length) return [];
      value = q.type === "multi" ? vs : vs[0];
    }
    return [{ question_id: q.id, value, rationale: s.rationale, confidence: s.confidence }];
  });
  return { suggestions: valid, model };
}

// ---------- 2. Review applicability determinations ----------
export const ApplicabilityReviewSchema = z.object({
  overall: z.string().describe("Two to four sentences on the overall picture and the most important risk in the determinations."),
  reviews: z.array(z.object({
    framework_id: z.string(),
    agrees_with_engine: z.boolean(),
    suggested_status: z.enum(["applicable", "likely_applicable", "not_applicable", "undetermined"]),
    confidence: Confidence,
    concerns: z.array(z.string()),
    follow_up_questions: z.array(z.string()).describe("Questions the consultant should ask the client to settle this."),
  })),
  missing_considerations: z.array(z.string()).describe("Obligations or frameworks the rule set may have missed given the answers (e.g. sectoral rules, CERT-In directions, contractual flow-downs)."),
});

export async function reviewApplicability(answers: AnswerMap, determinations: Determination[], businessDescription: string | null) {
  return structured({
    label: "applicability_review",
    schema: ApplicabilityReviewSchema,
    task: `Task: act as a second reviewer of a deterministic applicability engine.
The engine applied fixed rules to questionnaire answers. For each framework, check whether its status follows from the answers, whether the rationale is sound, and what an experienced consultant would still question.
Your review is advisory. It is shown next to the engine's output and never replaces it; a human decides whether to override.
Pay special attention to: answers marked "I don't know" or with inferred provenance, contradictions between answers, extraterritorial triggers (GDPR Art. 3(2), DPDP s.3(b)), and licence categories that imply obligations the client did not mention.
Return exactly one review per framework in the determinations list.`,
    input: [
      businessDescription ? clientInput("company description", businessDescription) : "",
      clientInput("questionnaire answers", answersBlock(answers)),
      `Engine determinations:\n${JSON.stringify(determinations.map(({ triggered_by, ...d }) => ({ ...d, triggered_by: triggered_by.map((t) => t.question_id) })))}`,
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 3. Review requirement modulation for one framework ----------
export const ModulationReviewSchema = z.object({
  summary: z.string(),
  flags: z.array(z.object({
    ref: z.string(),
    current_status: z.string(),
    suggested_status: z.enum(["mandatory", "conditional_active", "conditional_inactive", "optional"]),
    severity: z.enum(["high", "medium", "low"]),
    concern: z.string(),
  })).describe("Only requirements whose proposed status looks wrong or needs a human decision."),
  scoping_advice: z.array(z.string()).describe("Advice on over- or under-scoping, e.g. SOC 2 criteria not demanded by contracts, or a PCI SAQ that could be reduced by changing the checkout integration."),
});

export async function reviewModulation(frameworkName: string, result: ModulationResult, answers: AnswerMap) {
  const reqs = result.requirements.map((r) => ({ ref: r.ref, title: r.title, status: r.status, tier: r.tier, in_assessment: r.in_assessment, reason: r.reason }));
  const frameworkNotes: Record<string, string> = {
    iso27001: "Clauses 4–10 can never be excluded. Annex A applicability must ultimately come from the risk assessment; treat this output as a proposed Statement of Applicability and warn against SoA-first reverse-engineering.",
    soc2: "Security (CC series) is always in scope. Compare elected criteria with what the contract excerpt actually requires; over-election multiplies evidence burden.",
    pci_dss: "The SAQ selection drives scope. Explain concretely what would need to change in the payment integration to move to a smaller SAQ, and what would force a larger one.",
    dpdp: "Check fiduciary vs processor role, consent vs legitimate use, children's data, and Significant Data Fiduciary signals.",
    gdpr: "Check controller vs processor role, special category data, DPIA and DPO triggers, and Chapter V transfers.",
  };
  return structured({
    label: "modulation_review",
    schema: ModulationReviewSchema,
    task: `Task: review the proposed requirement scoping for one framework in a gap assessment.
The engine set each requirement's status from the client's answers. Flag only requirements whose status looks wrong or risky for an external audit, and give practical scoping advice.
${frameworkNotes[result.framework_id] ?? ""}`,
    input: [
      `Framework: ${frameworkName}`,
      clientInput("questionnaire answers", answersBlock(answers)),
      result.saq ? `Selected SAQ: ${JSON.stringify(result.saq)}` : "",
      `Proposed requirement statuses:\n${JSON.stringify(reqs)}`,
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 4. Check an exclusion justification (C2) ----------
export const JustificationSchema = z.object({
  verdict: z.enum(["acceptable", "weak", "reject"]).describe("reject = an auditor would not accept this or it contradicts the answers; weak = acceptable in principle but vague or unsupported."),
  issues: z.array(z.string()),
  contradicts_answers: z.array(z.string()).describe("Questionnaire answers that contradict the justification, if any."),
  auditor_view: z.string().describe("One or two sentences on how an external auditor would read this justification."),
  improved_draft: z.string().describe("A stronger justification using only facts present in the input. Mark any fact that must be confirmed as [CONFIRM: ...]."),
});

export async function checkJustification(framework: string, req: Requirement, justification: string, answers: AnswerMap) {
  return structured({
    effort: "medium",
    label: "exclusion_check",
    schema: JustificationSchema,
    task: `Task: assess a justification for excluding a requirement from a Statement of Applicability or equivalent scoping document.
A good justification states the specific facts that make the requirement irrelevant, the boundary it relies on, and any compensating arrangement (e.g. a supplier's controls). Generic statements ("not relevant", "N/A", "we are small") must be rejected.
Check the justification against the questionnaire answers and flag contradictions.`,
    input: [
      `Framework: ${framework}\nRequirement: ${req.ref} — ${req.title} (category: ${req.category}, exclusion tier: ${req.tier})`,
      clientInput("questionnaire answers", answersBlock(answers)),
      clientInput("proposed justification", justification),
    ].join("\n\n"),
  });
}

// ---------- 5. Score a gap finding ----------
export const GapSchema = z.object({
  implementation_status: z.enum(["not_implemented", "partially_implemented", "implemented", "not_assessable"]),
  design_score: z.number().int().describe("0–5: how well the described control is designed to meet the requirement."),
  operating_score: z.number().int().nullable().describe("0–5: how well the evidence shows it operates consistently. Null when no operating evidence is described."),
  maturity: z.enum(["nonexistent", "initial", "repeatable", "defined", "managed", "optimised"]),
  gap_summary: z.string(),
  gaps: z.array(z.string()),
  recommended_actions: z.array(z.object({ action: z.string(), priority: z.enum(["high", "medium", "low"]) })),
  evidence_to_request: z.array(z.string()),
  clarifying_questions: z.array(z.string()),
  confidence: Confidence,
});

export async function scoreGap(opts: {
  framework: string;
  req: Requirement & { reason: string };
  current_practice: string;
  evidence: string;
  context: string;
}) {
  const res = await structured({
    label: "gap_score",
    schema: GapSchema,
    task: `Task: assess one requirement in a compliance gap assessment.
Compare the client's described practice and evidence against what the requirement demands, as an experienced auditor would.
Score design (is the control designed to meet the requirement?) separately from operation (does evidence show it runs consistently over time?). Descriptions without evidence justify a design score at most; do not award operating credit for intentions or policies alone.
If the description is too thin to judge, use not_assessable, low confidence, and ask clarifying questions instead of guessing.`,
    input: [
      `Framework: ${opts.framework}\nRequirement: ${opts.req.ref} — ${opts.req.title}\nCategory: ${opts.req.category}\nWhy it is in scope: ${opts.req.reason}`,
      `Organisation context:\n${opts.context}`,
      clientInput("current practice", opts.current_practice || "(not provided)"),
      clientInput("evidence available", opts.evidence || "(not provided)"),
    ].join("\n\n"),
  });
  const clamp = (n: number | null) => (n === null ? null : Math.max(0, Math.min(5, Math.round(n))));
  return { ...res, data: { ...res.data, design_score: clamp(res.data.design_score)!, operating_score: clamp(res.data.operating_score) } };
}
