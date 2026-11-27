import type { AnswerValue } from "../types.ts";

/**
 * DPIA needs assessment. Deterministic and citable: it decides whether an activity needs a full
 * impact assessment, and says why. It does not write the DPIA itself.
 *
 * Criteria follow the EDPB (WP248) list, where two or more usually means a DPIA is required, plus
 * the processing GDPR Art. 35(3) names as always requiring one.
 */

export type DpiaOutcome = "required" | "recommended" | "borderline" | "not_required";

export interface DpiaTrigger {
  id: string;
  label: string;
  detail: string;
  /** Art. 35(3) cases require a DPIA on their own, whatever else is true. */
  mandatory_alone: boolean;
}

export interface DpiaScreening {
  outcome: DpiaOutcome;
  triggers: DpiaTrigger[];
  regimes: { regime: string; applies: boolean; note: string }[];
  basis: string;
}

export interface DpiaContext {
  fields: Record<string, AnswerValue>;
  /** Cross-border flows of this activity, with the data categories they carry. */
  flows: { cross_border: boolean; data_categories: string[] }[];
  gdprApplies: boolean;
  /** DPDP s.10 duties only reach a Significant Data Fiduciary. */
  dpdp: { applies: boolean; sdf: "notified" | "likely" | "no" | "unknown" };
}

const arr = (v: AnswerValue | undefined) => (Array.isArray(v) ? v : []);
const str = (v: AnswerValue | undefined) => (typeof v === "string" ? v : "");

const SPECIAL = ["health", "biometric", "racial_ethnic", "political", "religious", "trade_union", "sex_life", "criminal"];
const HIGHLY_PERSONAL = ["government_id", "financial", "payment_card", "payment_transaction"];
const LARGE = ["100k_1m", "gt_1m"];

export function screenDpia(ctx: DpiaContext): DpiaScreening {
  const f = ctx.fields;
  const categories = arr(f.data_categories);
  const special = [...arr(f.special_categories).filter((s) => s !== "none"), ...categories.filter((c) => SPECIAL.includes(c))];
  const subjects = arr(f.data_subject_categories);
  const large = LARGE.includes(str(f.volume_band));
  const triggers: DpiaTrigger[] = [];
  const add = (t: DpiaTrigger) => { if (!triggers.some((x) => x.id === t.id)) triggers.push(t); };

  if (str(f.automated_decisions) === "yes") {
    add({ id: "automated_decisions", label: "Automated decisions with legal or similar effect",
      detail: "Solely automated decisions about people — GDPR Art. 35(3)(a) names this as always requiring a DPIA.", mandatory_alone: true });
  }
  if (special.length && large) {
    add({ id: "special_large_scale", label: "Special category data at large scale",
      detail: `${[...new Set(special)].join(", ")} for ${str(f.volume_band).replace(/_/g, " ")} people — GDPR Art. 35(3)(b).`, mandatory_alone: true });
  } else if (special.length) {
    add({ id: "special_category", label: "Special category data",
      detail: `Processes ${[...new Set(special)].join(", ")}.`, mandatory_alone: false });
  }
  const monitoring = categories.some((c) => ["behavioural", "location"].includes(c)) && str(f.frequency) === "continuous";
  if (monitoring && large) {
    add({ id: "systematic_monitoring_large", label: "Systematic monitoring at large scale",
      detail: "Continuous behavioural or location data across a large population — GDPR Art. 35(3)(c).", mandatory_alone: true });
  } else if (monitoring) {
    add({ id: "systematic_monitoring", label: "Systematic monitoring", detail: "Continuous collection of behavioural or location data.", mandatory_alone: false });
  }
  const scoring = arr(f.purpose_category).some((p) => ["fraud_prevention", "analytics"].includes(p));
  if (scoring && str(f.automated_decisions) !== "yes") {
    add({ id: "evaluation_scoring", label: "Evaluation or scoring", detail: "Purpose includes profiling, analytics or fraud scoring.", mandatory_alone: false });
  }
  if (categories.some((c) => HIGHLY_PERSONAL.includes(c))) {
    add({ id: "highly_personal", label: "Highly personal data",
      detail: `Holds ${categories.filter((c) => HIGHLY_PERSONAL.includes(c)).join(", ").replace(/_/g, " ")}.`, mandatory_alone: false });
  }
  if (large && !triggers.some((t) => t.id.endsWith("_large") || t.id === "special_large_scale")) {
    add({ id: "large_scale", label: "Large-scale processing", detail: `Covers ${str(f.volume_band).replace(/_/g, " ")} people.`, mandatory_alone: false });
  }
  if (subjects.includes("children") || str(f.children_data) === "yes" || subjects.includes("employees")) {
    add({ id: "vulnerable", label: "Vulnerable data subjects",
      detail: subjects.includes("children") || str(f.children_data) === "yes"
        ? "Includes children." : "Employees — the power imbalance makes them vulnerable in the EDPB's sense.", mandatory_alone: false });
  }
  const sources = arr(f.sources);
  if (sources.length >= 2 && sources.some((s) => ["third_party", "another_controller"].includes(s))) {
    add({ id: "combining", label: "Matching or combining datasets", detail: "Data from different sources is combined.", mandatory_alone: false });
  }
  const sensitiveAbroad = ctx.flows.filter((x) => x.cross_border && x.data_categories.some((c) => SPECIAL.includes(c) || HIGHLY_PERSONAL.includes(c)));
  if (sensitiveAbroad.length) {
    add({ id: "sensitive_abroad", label: "Sensitive data transferred abroad",
      detail: `${sensitiveAbroad.length} cross-border flow(s) carry sensitive categories.`, mandatory_alone: false });
  }

  const mandatory = triggers.some((t) => t.mandatory_alone);
  const highRisk = mandatory || triggers.length >= 2;

  const sdfRequired = ctx.dpdp.applies && ctx.dpdp.sdf === "notified";
  const sdfPossible = ctx.dpdp.applies && (ctx.dpdp.sdf === "likely" || ctx.dpdp.sdf === "unknown");
  const regimes = [
    { regime: "GDPR Art. 35", applies: ctx.gdprApplies,
      note: ctx.gdprApplies ? "Applies to this organisation." : "GDPR does not apply to this organisation." },
    { regime: "DPDP s.10(2)(c)", applies: sdfRequired,
      note: !ctx.dpdp.applies ? "DPDP does not apply." : sdfRequired ? "Notified as a Significant Data Fiduciary — periodic DPIAs are mandatory."
        : sdfPossible ? "Possibly a Significant Data Fiduciary; becomes mandatory on notification." : "Not a Significant Data Fiduciary, so DPDP sets no DPIA duty." },
  ];
  const legalDuty = ctx.gdprApplies || sdfRequired;

  let outcome: DpiaOutcome;
  let basis: string;
  if (!triggers.length) {
    outcome = "not_required";
    basis = "No high-risk indicators were found.";
  } else if (highRisk && legalDuty) {
    outcome = "required";
    basis = mandatory
      ? "A case GDPR Art. 35(3) names explicitly applies, which requires a DPIA by itself."
      : `${triggers.length} high-risk criteria apply; two or more usually mean a DPIA is required.`;
  } else if (highRisk) {
    outcome = "recommended";
    basis = `The processing is high-risk (${triggers.length} criteria), but no regime here imposes a DPIA duty${sdfPossible ? " yet" : ""}. Doing one is still good practice${sdfPossible ? ", and becomes mandatory if the organisation is notified as an SDF" : ""}.`;
  } else {
    outcome = "borderline";
    basis = "One high-risk criterion applies. Record why a DPIA is or is not needed.";
  }
  return { outcome, triggers, regimes, basis };
}
