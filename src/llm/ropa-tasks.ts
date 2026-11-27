import { z } from "zod";
import { DATA_CATEGORIES } from "../catalog/data-categories.ts";
import { countryName } from "../catalog/countries.ts";
import type { AnswerValue, Question, ResidencyResult } from "../types.ts";
import { clientInput, structured } from "./client.ts";

const Confidence = z.enum(["high", "medium", "low"]);

function questionCatalog(questions: Question[]) {
  return questions.map((q) => ({
    id: q.id, text: q.text, type: q.type,
    options: q.options?.map((o) => o.value),
  }));
}

// ---------- 1. Draft an activity from a narrative ----------
const DraftSchema = z.object({
  answers: z.array(z.object({
    question_id: z.string(),
    values: z.array(z.string()).describe("Option values for single/multi questions; empty for text questions."),
    text_value: z.string().nullable(),
    rationale: z.string(),
    confidence: Confidence,
  })),
  open_questions: z.array(z.string()).describe("What the department must still be asked before this record is defensible."),
});

export async function draftActivity(description: string, questions: Question[]) {
  const { data, model } = await structured({
    effort: "medium",
    label: "ropa_draft_activity",
    schema: DraftSchema,
    task: `Task: draft a record of processing activity (GDPR Art. 30) from a department's description of what it does.
Only answer what the description supports. Leave anything else out and raise it under open_questions instead — an invented retention period or lawful basis is worse than a blank.
Use only the listed option values.

Questionnaire:
${JSON.stringify(questionCatalog(questions))}`,
    input: clientInput("what the department says it does", description),
  });

  // Keep only answers that match the live questionnaire and its allowed options.
  const valid = data.answers.flatMap((a) => {
    const q = questions.find((x) => x.id === a.question_id);
    if (!q) return [];
    if (q.type === "text") return a.text_value ? [{ question_id: q.id, value: a.text_value as AnswerValue, rationale: a.rationale, confidence: a.confidence }] : [];
    const allowed = new Set(q.options?.map((o) => o.value));
    const vs = a.values.filter((v) => allowed.has(v));
    if (!vs.length) return [];
    return [{ question_id: q.id, value: (q.type === "multi" ? vs : vs[0]) as AnswerValue, rationale: a.rationale, confidence: a.confidence }];
  });
  return { answers: valid, open_questions: data.open_questions, model };
}

// ---------- 2. Cluster discovery findings ----------
export const ClusterSchema = z.object({
  clusters: z.array(z.object({
    name: z.string().describe("What a business person would call this store, e.g. \"HR payroll exports\"."),
    description: z.string(),
    key_prefix: z.string().describe("The exact directory path or table prefix from the input that identifies this group."),
    store_kind: z.enum(["file_share", "endpoint", "database", "saas", "cloud_storage", "other"]),
    data_types: z.array(z.string()),
    confidence: Confidence,
    false_positive_risk: z.enum(["high", "medium", "low"]).describe("high when the detected identifiers are likely to be something else, e.g. invoice numbers passing a checksum."),
    suggested_activity: z.object({
      name: z.string(),
      department: z.string(),
      purpose: z.string(),
      data_subject_categories: z.array(z.string()),
      data_categories: z.array(z.string()),
      likely_lawful_basis: z.array(z.string()),
      suggested_retention: z.string(),
      notes: z.string(),
    }).nullable().describe("The processing activity this store probably belongs to, or null if it is not clear."),
  })),
  overall: z.string(),
  risks: z.array(z.string()).describe("Exposure worth raising, e.g. a store readable by everyone, or very old data still present."),
});

export async function clusterFindings(groups: unknown[], orgContext: string) {
  return structured({
    label: "discovery_cluster",
    schema: ClusterSchema,
    task: `Task: turn raw PII discovery output into a reviewable inventory.
You receive pre-aggregated groups of scan findings — directory or table prefixes with detected identifier types and counts. No file contents are available to you and none should be assumed.
Group them into logical data stores a business would recognise, and for each, propose the processing activity it likely belongs to so a consultant can confirm it.
Judge false positive risk honestly: identifier patterns can be matched by invoice numbers, order ids or test data. Say so when the evidence is thin.
What the scanner already guarantees: Aadhaar matches passed the Verhoeff checksum, payment cards passed Luhn, GSTIN and IBAN passed their own checksums, and PAN passed its holder-type rule. Structural false positives are therefore possible but not common — a number that merely looks similar will already have been discarded. What checksums cannot tell you is whether the data is real, synthetic or test data, or whether the store is still in use; weigh those instead.
Use key_prefix values exactly as they appear in the input, because they are used to match findings back.

Known data categories: ${JSON.stringify(DATA_CATEGORIES.map((c) => c.id))}`,
    input: [orgContext ? `Organisation context:\n${orgContext}` : "", clientInput("aggregated scan findings", JSON.stringify(groups))].filter(Boolean).join("\n\n"),
  });
}

// ---------- 3. Review the register ----------
export const RegisterReviewSchema = z.object({
  summary: z.string(),
  findings: z.array(z.object({
    activity_ref: z.string(),
    severity: z.enum(["high", "medium", "low"]),
    issue: z.string(),
    suggested_fix: z.string(),
  })),
  missing_activities: z.array(z.string()).describe("Processing every organisation like this one normally has, but which is absent from the register."),
});

export async function reviewRegister(activities: unknown[], orgContext: string, layerAContradictions: string[]) {
  return structured({
    label: "ropa_register_review",
    schema: RegisterReviewSchema,
    task: `Task: review a record of processing activities as a data protection auditor would.
Look for records that would not survive scrutiny: a purpose that is really a system name, a lawful basis that does not fit the purpose, consent with no withdrawal route, retention that is not a period, transfers with no mechanism, processor records with no named controller, special category data with no Art. 9 condition.
Also name processing that an organisation of this type almost certainly performs but has not recorded — recruitment, CCTV, payroll, marketing, vendor management, support ticketing.
Be specific and reference the activity ref. Deterministic checks have already run, so concentrate on judgement.`,
    input: [
      orgContext ? `Organisation context:\n${orgContext}` : "",
      layerAContradictions.length ? `Categories recorded in the ROPA that the assessment questionnaire denied: ${layerAContradictions.join(", ")}` : "",
      clientInput("register", JSON.stringify(activities)),
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 4. Draft a transfer impact assessment ----------
export const TiaSchema = z.object({
  law_review: z.string().describe("The destination country's legal framework for government access to data held by private companies, named instruments included."),
  government_access: z.string().describe("Whether the importer could be compelled to disclose, the routes available to authorities, and the redress a data subject would have."),
  safeguards: z.array(z.string()).describe("Contractual and organisational safeguards that apply, e.g. the SCC module in use."),
  supplementary_measures: z.array(z.string()).describe("Technical measures that would make the transfer defensible, e.g. encryption with keys held only in the exporting country."),
  residual_risk: z.enum(["low", "medium", "high"]),
  conclusion: z.string().describe("Whether the transfer can proceed and on what conditions. State plainly where legal advice is needed."),
  open_points: z.array(z.string()),
});

export async function draftTia(input: {
  origin: string;
  destination: string;
  data_categories: string[];
  volume: string | null;
  recipient: string;
  mechanism: string | null;
  residency: ResidencyResult[];
  context: string;
}) {
  return structured({
    label: "tia_draft",
    schema: TiaSchema,
    task: `Task: draft a transfer impact assessment for a cross-border transfer of personal data.
Follow the Schrems II structure: describe the transfer, assess the destination country's law on government access, judge whether the chosen transfer tool is effective in practice, and identify supplementary measures.
This is a draft for a human to verify and adopt — never present it as settled legal advice, and say explicitly where counsel is required. Do not overstate certainty about foreign law.`,
    input: [
      `Transfer: ${countryName(input.origin)} → ${countryName(input.destination)}`,
      `Recipient: ${input.recipient}`,
      `Data categories: ${input.data_categories.join(", ") || "not specified"}`,
      `Volume: ${input.volume ?? "not specified"}`,
      `Transfer mechanism recorded: ${input.mechanism ?? "none"}`,
      `Rule engine output: ${JSON.stringify(input.residency)}`,
      input.context ? `Organisation context:\n${input.context}` : "",
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 5. Summarise what changed between versions ----------
export const DiffSchema = z.object({
  summary: z.string(),
  material_changes: z.array(z.object({
    field: z.string(),
    change: z.string(),
    significance: z.enum(["high", "medium", "low"]),
    action_needed: z.string().nullable(),
  })),
  requires_resignature: z.boolean(),
});

export async function summariseDiff(before: unknown, after: unknown) {
  return structured({
    effort: "medium",
    label: "version_diff",
    schema: DiffSchema,
    task: `Task: compare two versions of a processing activity record and report what materially changed.
Ignore cosmetic edits. Flag anything that changes the compliance position: purpose, lawful basis, data categories, recipients, transfers, retention, or security measures. Say whether the change is significant enough that a previous sign-off should no longer stand.`,
    input: [clientInput("previous version", JSON.stringify(before)), clientInput("current version", JSON.stringify(after))].join("\n\n"),
  });
}

// ---------- 6. Propose the register itself ----------
export const SuggestActivitiesSchema = z.object({
  activities: z.array(z.object({
    ref: z.string().describe("A short reference such as ROPA-01, unique within the list."),
    name: z.string(),
    department: z.string().describe("Use one of the allowed department values."),
    record_type: z.enum(["controller", "processor", "joint_controller"]),
    purpose: z.string().describe("Why the data is processed, in the client's terms — not a system name."),
    purpose_category: z.array(z.string()),
    lawful_basis: z.array(z.string()).describe("GDPR bases. Use [\"not_applicable\"] when no EU or UK personal data is involved."),
    dpdp_basis: z.array(z.string()),
    data_subject_categories: z.array(z.string()),
    data_categories: z.array(z.string()),
    frequency: z.string(),
    cross_border: z.enum(["yes", "no"]),
    retention_period: z.string().describe("A period a reader can act on, or an empty string when there is no basis to guess."),
    retention_trigger: z.string(),
    evidence: z.string().describe("What in the inputs implies this activity exists — an answer, an asset, a licence, a scan finding."),
    confidence: Confidence,
    priority: z.enum(["core", "likely", "possible"]).describe("core = this organisation certainly does it; possible = worth asking about."),
  })),
  notes: z.array(z.string()).describe("Anything the consultant should check before accepting these, including activities deliberately not proposed."),
});

/** Every organisation has most of these; naming them stops the model proposing only the interesting ones. */
export const UNIVERSAL_ACTIVITIES = [
  "Payroll and benefits administration",
  "Recruitment and candidate management",
  "Employee records and HR administration",
  "Customer or user support and ticketing",
  "Marketing communications and campaign management",
  "Website and product analytics",
  "Vendor and supplier management",
  "IT access management, logging and security monitoring",
  "Finance, billing and accounts",
  "CCTV and physical access control (only where premises exist)",
  "Legal, regulatory and statutory reporting",
];

export async function suggestActivities(input: {
  context: string;
  allowedValues: Record<string, string[]>;
  existing: { ref: string; name: string }[];
  assets: { name: string; kind: string; country: string | null }[];
  discovery: unknown[];
}) {
  return structured({
    label: "ropa_suggest_activities",
    schema: SuggestActivitiesSchema,
    task: `Task: propose the record of processing activities an organisation should have, before anyone has written one.
You are given what the compliance assessment already established about the organisation, its systems, and anything a data discovery scan found. From that, work out what processing this organisation actually performs.
Cover both the obvious business-specific processing and the back-office processing every organisation forgets. This checklist is a floor, not a ceiling — include what applies and say in notes what you deliberately left out:
${UNIVERSAL_ACTIVITIES.map((a) => `- ${a}`).join("\n")}

Rules:
- Propose separate activities where the purpose, lawful basis, data subjects or retention genuinely differ. Do not merge payroll into general HR, or marketing into support.
- Where the organisation acts on another company's instructions, propose a processor record and say so.
- Use only the allowed option values given below. For anything you cannot infer, give an empty array or empty string rather than a guess — a blank is corrected in seconds, a plausible wrong answer survives to the audit.
- Retention periods must be real periods. If no statutory or contractual period is evident, leave it empty and raise it in notes.
- Do not propose activities that duplicate the existing ones listed.

Allowed option values:
${JSON.stringify(input.allowedValues)}`,
    input: [
      `Organisation context:\n${input.context}`,
      input.assets.length ? `Known systems:\n${JSON.stringify(input.assets)}` : "",
      input.discovery.length ? `Data stores found by discovery:\n${JSON.stringify(input.discovery)}` : "",
      input.existing.length ? `Activities already in the register (do not repeat):\n${JSON.stringify(input.existing)}` : "The register is currently empty.",
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 7. Controller or processor? ----------
export const RoleSchema = z.object({
  record_type: z.enum(["controller", "processor", "joint_controller"]),
  confidence: Confidence,
  rationale: z.string().describe("The specific facts in the record that point to this role."),
  confirm_with: z.array(z.string()).describe("Questions that would settle it if the evidence is thin, e.g. who decides the purpose, whose instructions are followed."),
});

export async function suggestRecordType(activity: { name: string; fields: unknown }) {
  return structured({
    label: "ropa_suggest_role",
    effort: "medium",
    schema: RoleSchema,
    task: `Task: decide whether the organisation acts as controller, processor or joint controller for one processing activity.
The test is who determines the purposes and essential means. Acting on a customer's documented instructions points to processor; deciding why the data is processed points to controller; deciding together with another organisation points to joint controller.
This is a suggestion for a privacy professional to confirm. Say so when the evidence is thin rather than guessing confidently.`,
    input: clientInput("processing activity", JSON.stringify(activity)),
  });
}

// ---------- 8. ROPA -> assets -> data flows ----------
export const FlowMapSchema = z.object({
  assets: z.array(z.object({
    name: z.string(),
    kind: z.enum(["application", "database", "file_share", "endpoint", "saas", "cloud_storage", "physical"]),
    existing_id: z.number().nullable().describe("The id of a matching asset already in the inventory, or null if it is new."),
    country: z.string().nullable().describe("ISO country code only if the input states it. Never guess — leave null."),
    evidence: z.string().describe("Which answer or record this came from."),
    from_unconfirmed: z.boolean().describe("True if it rests only on answers marked unconfirmed."),
  })),
  third_parties: z.array(z.object({
    name: z.string(),
    role: z.enum(["processor", "sub_processor", "joint_controller", "recipient"]),
    existing_id: z.number().nullable(),
    country: z.string().nullable().describe("ISO country code only if stated. Never guess."),
    evidence: z.string(),
    from_unconfirmed: z.boolean(),
  })),
  flows: z.array(z.object({
    name: z.string().describe("A short description, e.g. \"Loan applications to KYC vendor\"."),
    source: z.string().describe("Name of the source asset exactly as in your assets list, or \"Data subject\" for direct collection."),
    destination: z.string().describe("Name of an asset or third party exactly as in your lists."),
    data_categories: z.array(z.string()),
    transfer_mechanism: z.string().nullable(),
    evidence: z.string(),
  })),
  notes: z.array(z.string()),
});

export async function mapActivityFlows(input: {
  activity: unknown;
  assets: { id: number; name: string; kind: string; country: string | null }[];
  third_parties: { id: number; name: string; role: string; country: string | null }[];
  discovery: unknown[];
  allowedCategories: string[];
}) {
  return structured({
    label: "ropa_map_flows",
    schema: FlowMapSchema,
    task: `Task: turn one record of processing activity into the systems, third parties and data flows it implies, so a data flow map can be drawn.
Read the systems, processors, recipients and transfer answers. Propose each distinct system and third party, matching existing inventory entries by name or obvious equivalence instead of duplicating them. Then propose the flows of personal data between them, in the order data actually moves.
Rules:
- Countries drive the legal analysis downstream. Give a country only when the input states it or an existing inventory entry already has it. Otherwise null — a guessed country produces a wrong legal answer that looks right.
- Answers marked "unconfirmed" were inferred by an earlier AI step and not checked by a person. You may use them, but set from_unconfirmed to true.
- Each flow's data categories must be a subset of the activity's own categories. Allowed values: ${JSON.stringify(input.allowedCategories)}.
- Do not invent systems the input gives no basis for. If something is clearly missing, say so in notes.`,
    input: [
      clientInput("activity", JSON.stringify(input.activity)),
      `Existing assets: ${JSON.stringify(input.assets)}`,
      `Existing third parties: ${JSON.stringify(input.third_parties)}`,
      input.discovery.length ? `Data stores found by discovery: ${JSON.stringify(input.discovery)}` : "",
    ].filter(Boolean).join("\n\n"),
  });
}

// ---------- 9. Suggested risks ----------
export const RiskSuggestionSchema = z.object({
  risks: z.array(z.object({
    title: z.string(),
    description: z.string().describe("What could happen to the people concerned, and how."),
    likelihood: z.number().int().describe("1 rare … 5 almost certain."),
    impact: z.number().int().describe("1 negligible … 5 severe, for the individuals."),
    treatment: z.enum(["mitigate", "accept", "transfer", "avoid"]),
    treatment_plan: z.string(),
    rationale: z.string().describe("The facts in the record behind this risk and its rating."),
  })),
});

export async function suggestRisks(input: { activity: unknown; flows: unknown; dpia_triggers: unknown }) {
  const res = await structured({
    label: "ropa_suggest_risks",
    schema: RiskSuggestionSchema,
    task: `Task: identify the privacy risks of one processing activity, as a privacy analyst would at evaluation.
Risk here means risk to the individuals whose data it is — wrongful decisions, exposure, discrimination, loss of control, financial harm — not risk to the company.
Rate likelihood and impact on 1–5 from the facts given; do not inflate. Propose a concrete treatment for each. Prefer five well-founded risks over fifteen generic ones, and tie each to something specific in the record.
These are suggestions; an analyst accepts, edits or rejects each one.`,
    input: [
      clientInput("activity", JSON.stringify(input.activity)),
      `Data flows and residency results: ${JSON.stringify(input.flows)}`,
      `DPIA triggers found: ${JSON.stringify(input.dpia_triggers)}`,
    ].join("\n\n"),
  });
  const clamp = (n: number) => Math.max(1, Math.min(5, Math.round(n)));
  return { ...res, data: { risks: res.data.risks.map((r) => ({ ...r, likelihood: clamp(r.likelihood), impact: clamp(r.impact) })) } };
}

// ---------- 10. Review of one activity ----------
export const ActivityReviewSchema = z.object({
  summary: z.string(),
  issues: z.array(z.object({
    severity: z.enum(["high", "medium", "low"]),
    area: z.enum(["purpose", "lawful_basis", "data", "recipients", "transfers", "retention", "security", "dpia", "risks", "other"]),
    issue: z.string(),
    suggested_fix: z.string(),
  })),
  questions_for_owner: z.array(z.string()).describe("What to ask the process owner to close the gaps."),
  ready_for_approval: z.boolean().describe("Whether, on this evidence, a privacy manager could reasonably approve it."),
});

export async function reviewActivity(input: { activity: unknown; flows: unknown; risks: unknown; dpia: unknown; findings: unknown }) {
  return structured({
    label: "ropa_activity_review",
    schema: ActivityReviewSchema,
    task: `Task: review a single record of processing activity before a privacy manager approves it, as an experienced auditor would.
Check that the purpose is a real purpose rather than a system name, the lawful basis fits it, the categories and recipients are consistent with the flows, retention is an actionable period, transfers have mechanisms, the DPIA decision matches the triggers, and the risks recorded match what the processing actually does.
Be specific, and point to the field concerned. Deterministic checks have already run, so concentrate on judgement and inconsistency between parts of the record.`,
    input: [
      clientInput("activity", JSON.stringify(input.activity)),
      `Data flows: ${JSON.stringify(input.flows)}`,
      `Risks: ${JSON.stringify(input.risks)}`,
      `DPIA screening and decision: ${JSON.stringify(input.dpia)}`,
      `Auditor findings: ${JSON.stringify(input.findings)}`,
    ].join("\n\n"),
  });
}
