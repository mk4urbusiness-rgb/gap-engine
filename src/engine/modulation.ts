import { LAYER_B, LAYER_B_BY_ID } from "../catalog/modulators.ts";
import { LAYER_A_BY_ID } from "../catalog/questions.ts";
import { DPDP } from "../catalog/requirements/dpdp.ts";
import { GDPR } from "../catalog/requirements/gdpr.ts";
import { ISO27001 } from "../catalog/requirements/iso27001.ts";
import { PCI, SAQ_APPROX_COUNT, type Saq } from "../catalog/requirements/pci.ts";
import { SOC2, TSC_CATEGORY_PREFIX } from "../catalog/requirements/soc2.ts";
import type {
  AnswerMap, AnswerValue, ExclusionRecord, Question, Requirement, RequirementApplicability, RequirementStatus, Trigger,
} from "../types.ts";
import { formatAnswer } from "./applicability.ts";
import { isVisible } from "./conditions.ts";

export const CATALOGS: Record<string, Requirement[]> = {
  iso27001: ISO27001,
  soc2: SOC2,
  pci_dss: PCI,
  dpdp: DPDP,
  gdpr: GDPR,
};

interface Mod {
  status: RequirementStatus;
  reason: string;
  qs: string[];
  elected?: boolean;
}

const PENDING = "Modulating input not yet answered (or \"I don't know\") — kept in scope until confirmed.";

class H {
  constructor(private answers: AnswerMap) {}

  v(q: string): AnswerValue | undefined {
    const a = this.answers[q];
    const question = LAYER_B_BY_ID[q] ?? LAYER_A_BY_ID[q];
    if (question && !isVisible(question.show_if, this.answers)) return undefined;
    if (!a || a.unknown || a.value === null || (Array.isArray(a.value) && !a.value.length)) return undefined;
    return a.value;
  }
  known(q: string) { return this.v(q) !== undefined; }
  is(q: string, x: string) { return this.v(q) === x; }
  has(q: string, ...xs: string[]) {
    const v = this.v(q);
    return Array.isArray(v) && xs.some((x) => v.includes(x));
  }
}

/** Sets refs active/inactive on a yes/no condition; unknown inputs keep them active. */
function gate(out: Record<string, Mod>, refs: string[], qs: string[], cond: boolean | undefined, active: string, inactive: string) {
  for (const ref of refs) {
    if (cond === undefined) out[ref] = { status: "conditional_active", reason: PENDING, qs };
    else out[ref] = cond ? { status: "conditional_active", reason: active, qs } : { status: "conditional_inactive", reason: inactive, qs };
  }
}

const known = (h: H, ...qs: string[]) => qs.every((q) => h.known(q));

// ---------- ISO 27001 ----------
function modIso(h: H): Record<string, Mod> {
  const o: Record<string, Mod> = {};
  const dev = known(h, "iso_dev_inhouse") ? h.is("iso_dev_inhouse", "yes") : undefined;
  gate(o, ["A.8.4", "A.8.25", "A.8.26", "A.8.27", "A.8.28", "A.8.29", "A.8.31", "A.8.33"], ["iso_dev_inhouse"], dev,
    "In-house software development.", "No in-house development; confirm through the risk assessment before excluding.");

  const outsourcedDev = known(h, "iso_outsourcing") ? h.has("iso_outsourcing", "dev") : undefined;
  gate(o, ["A.8.30"], ["iso_outsourcing"], outsourcedDev, "Development is outsourced.", "No outsourced development.");

  const suppliers = known(h, "iso_outsourcing", "iso_cloud")
    ? h.has("iso_outsourcing", "dev", "it_ops") || h.is("iso_cloud", "yes")
    : h.has("iso_outsourcing", "dev", "it_ops") || h.is("iso_cloud", "yes") || undefined;
  gate(o, ["A.5.19", "A.5.20", "A.5.21", "A.5.22"], ["iso_outsourcing", "iso_cloud"], suppliers,
    "Outsourced services or cloud providers in use.", "No outsourcing or cloud suppliers reported (unusual — verify).");

  const cloud = known(h, "iso_cloud") ? h.is("iso_cloud", "yes") : undefined;
  gate(o, ["A.5.23"], ["iso_cloud"], cloud, "Cloud services in use.", "No cloud services in use.");

  const physical = h.v("iso_physical") as string | undefined;
  const facility = ["A.7.1", "A.7.2", "A.7.4", "A.7.5", "A.7.6", "A.7.11", "A.7.12", "A.7.13"];
  const office = ["A.7.3", "A.7.8"];
  if (!physical) {
    gate(o, [...facility, ...office], ["iso_physical"], undefined, "", "");
  } else if (physical === "none") {
    gate(o, [...facility, ...office], ["iso_physical"], false, "", "Fully remote with no controlled premises; physical controls are proposed for exclusion (A.7.7, A.7.9, A.7.10, A.7.14 remain for remote equipment).");
  } else if (physical === "coworking") {
    gate(o, office, ["iso_physical"], true, "Shared workspace: protect own desks, rooms and equipment.", "");
    gate(o, facility, ["iso_physical"], false, "", "Building perimeter, utilities and cabling are controlled by the workspace operator; rely on operator assurances.");
  } else {
    gate(o, [...facility, ...office], ["iso_physical"], true, physical === "datacentre" ? "Own office and server room / data centre." : "Own office premises.", "");
  }

  const crypto = h.v("iso_crypto") as string | undefined;
  gate(o, ["A.8.24"], ["iso_crypto"], crypto === undefined ? undefined : crypto !== "none",
    crypto === "self" ? "Self-managed keys: full key lifecycle management required." : "Provider-managed cryptography: policy, algorithm and provider-assurance aspects apply.",
    "No cryptography reported — almost every organisation uses TLS or disk encryption; verify before excluding.");

  const remote = known(h, "iso_remote") ? h.is("iso_remote", "yes") : undefined;
  gate(o, ["A.6.7"], ["iso_remote"], remote, "Remote or hybrid working allowed.", "No remote working.");

  if (known(h, "iso_byod")) {
    o["A.8.1"] = { status: "conditional_active", qs: ["iso_byod"], reason: h.is("iso_byod", "yes") ? "BYOD allowed: endpoint controls must cover personal devices (MDM/containerisation)." : "Company-managed endpoints only." };
  }
  if (known(h, "iso_hr")) {
    o["A.6.1"] = { status: "conditional_active", qs: ["iso_hr"], reason: h.is("iso_hr", "yes") ? "Formal HR function performs screening." : "No formal HR function: screening is still required; assign ownership explicitly." };
  }
  if (h.is("iso_customer_premises", "yes")) {
    o["A.7.9"] = { status: "conditional_active", qs: ["iso_customer_premises"], reason: "Work on customer premises / customer devices increases off-premises asset risk." };
  }
  if (known(h, "iso_legal_register")) {
    o["A.5.31"] = { status: "conditional_active", qs: ["iso_legal_register"], reason: h.is("iso_legal_register", "yes") ? "Legal register maintained." : "No legal register yet — likely gap." };
  }
  return o;
}

// ---------- SOC 2 ----------
function modSoc2(h: H): Record<string, Mod> {
  const o: Record<string, Mod> = {};
  const elected = (h.v("soc2_tsc") as string[] | undefined) ?? [];
  for (const req of SOC2.filter((r) => r.base === "optional")) {
    const cat = Object.entries(TSC_CATEGORY_PREFIX).find(([, prefix]) =>
      prefix === "P" ? /^P\d/.test(req.ref) : req.ref.startsWith(prefix),
    )?.[0];
    const isElected = !!cat && elected.includes(cat);
    o[req.ref] = {
      status: "optional", elected: isElected, qs: ["soc2_tsc"],
      reason: isElected ? `Elected: ${req.category} criteria in scope.` : `${req.category} not elected.`,
    };
  }
  if (h.is("soc2_subservice_method", "carve_out")) {
    o["CC6.4"] = { status: "mandatory", qs: ["soc2_subservice_method"], reason: "Carve-out: data-centre physical access is covered by subservice reports; office physical access still applies." };
  }
  return o;
}

// ---------- PCI DSS ----------
export interface SaqSelection {
  saq: Saq;
  reason: string;
  confidence: "high" | "medium" | "low";
  qs: string[];
}

function selectSaq(h: H): SaqSelection {
  if (h.is("pci_service_provider", "yes")) return { saq: "D-SP", reason: "Service provider handling card data for others.", confidence: "high", qs: ["pci_service_provider"] };
  if (h.is("pci_stores_pan", "yes")) return { saq: "D", reason: "Full card numbers stored electronically.", confidence: "high", qs: ["pci_stores_pan"] };
  const method = h.v("a4_card_acceptance") as string | undefined;
  const qs = ["a4_card_acceptance", "pci_stores_pan", "pci_service_provider"];
  const pending = !known(h, "pci_stores_pan", "pci_service_provider");
  const conf = (c: SaqSelection["confidence"]) => (pending ? "low" : c);
  switch (method) {
    case "redirect":
      return { saq: "A", reason: "Fully outsourced redirect; no card data touches your systems.", confidence: conf("high"), qs };
    case "hosted_fields": {
      const f = h.v("pci_iframe");
      if (f === "all_iframe") return { saq: "A", reason: "All payment fields served in the provider's iframe.", confidence: conf("medium"), qs: [...qs, "pci_iframe"] };
      if (f === "page_scripts") return { saq: "A-EP", reason: "Your page can affect the payment form (scripts / direct post).", confidence: conf("high"), qs: [...qs, "pci_iframe"] };
      return { saq: "A-EP", reason: "Iframe implementation unconfirmed; conservatively A-EP until verified.", confidence: "low", qs: [...qs, "pci_iframe"] };
    }
    case "terminals": {
      const t = h.v("pci_terminal") as string | undefined;
      const map: Record<string, Saq> = { standalone_dial: "B", standalone_ip: "B-IP", virtual: "C-VT", pos_internet: "C", p2pe: "P2PE" };
      if (t && map[t]) return { saq: map[t], reason: `Card-present setup: ${formatAnswer(LAYER_B_BY_ID.pci_terminal, t)}.`, confidence: conf("medium"), qs: [...qs, "pci_terminal"] };
      return { saq: "D", reason: "Terminal setup unconfirmed; widest scope assumed until verified.", confidence: "low", qs: [...qs, "pci_terminal"] };
    }
    case "servers_touch":
      return { saq: "D", reason: "Card data passes through your servers.", confidence: "high", qs };
    default:
      return { saq: "D", reason: "Card acceptance method unknown; widest scope assumed.", confidence: "low", qs };
  }
}

function modPci(h: H): { mods: Record<string, Mod>; saq: SaqSelection } {
  const saq = selectSaq(h);
  const mods: Record<string, Mod> = {};
  for (const r of PCI) {
    const cov = r.saq[saq.saq];
    mods[r.ref] = cov === "none"
      ? { status: "conditional_inactive", reason: `Not included in SAQ ${saq.saq}.`, qs: saq.qs }
      : { status: "conditional_active", reason: `${cov === "full" ? "Fully" : "Partially"} in scope under SAQ ${saq.saq}.`, qs: saq.qs };
  }
  return { mods, saq };
}

// ---------- DPDP ----------
function modDpdp(h: H): Record<string, Mod> {
  const o: Record<string, Mod> = {};
  const role = h.v("dpdp_role") as string | undefined;
  if (role === "processor") {
    const fiduciaryOnly = ["s.4", "s.5", "s.6", "s.6(7)", "s.7", "s.8(1)", "s.8(2)", "s.8(3)", "s.8(7)", "s.8(9)", "s.8(10)", "s.9(1)", "s.9(3)", "s.10(2)(a)", "s.10(2)(b)", "s.10(2)(c)", "s.11", "s.12", "s.13", "s.14", "s.16"];
    for (const ref of fiduciaryOnly) {
      o[ref] = { status: "conditional_inactive", qs: ["dpdp_role"], reason: "Data Processor only: this duty sits with the Data Fiduciary and reaches you through contract, not directly." };
    }
    for (const ref of ["s.8(4)", "s.8(5)", "s.8(6)"]) {
      o[ref] = { status: "mandatory", qs: ["dpdp_role"], reason: "Flows down contractually from the Data Fiduciary; security and breach support are expected of processors." };
    }
    return o;
  }
  const bases = h.known("dpdp_basis") ? (h.v("dpdp_basis") as string[]) : undefined;
  gate(o, ["s.5", "s.6"], ["dpdp_basis"], bases && bases.includes("consent"), "Consent relied on: notice and consent machinery required.", "Consent not relied on.");
  gate(o, ["s.7"], ["dpdp_basis"], bases && bases.includes("legitimate_use"), "Legitimate uses relied on.", "Legitimate uses not relied on.");
  o["s.6(7)"] = h.is("dpdp_consent_manager", "yes")
    ? { status: "optional", elected: true, qs: ["dpdp_consent_manager"], reason: "Registered Consent Manager in use." }
    : { status: "optional", elected: false, qs: ["dpdp_consent_manager"], reason: "No Consent Manager elected." };
  const procs = h.known("a3_uses_processors") ? h.is("a3_uses_processors", "yes") : undefined;
  gate(o, ["s.8(2)"], ["a3_uses_processors"], procs, "Data Processors engaged.", "No Data Processors engaged.");
  const children = h.known("a3_data_types") ? h.has("a3_data_types", "children") : undefined;
  gate(o, ["s.9(1)", "s.9(3)"], ["a3_data_types"], children, "Children's personal data processed.", "No children's data processed.");
  const sdf = h.v("dpdp_sdf") as string | undefined;
  gate(o, ["s.10(2)(a)", "s.10(2)(b)", "s.10(2)(c)"], ["dpdp_sdf"], sdf === undefined ? undefined : sdf !== "no",
    sdf === "notified" ? "Notified as a Significant Data Fiduciary." : "Possible SDF: prepare provisionally; status depends on government notification.",
    "Not a Significant Data Fiduciary.");
  const transfers = h.known("a3_transfers") ? h.has("a3_transfers", "out_of_india") : undefined;
  gate(o, ["s.16"], ["a3_transfers"], transfers, "Personal data transferred outside India.", "No transfers outside India.");
  return o;
}

// ---------- GDPR ----------
function modGdpr(h: H): Record<string, Mod> {
  const o: Record<string, Mod> = {};
  const role = h.v("gdpr_role") as string | undefined;
  gate(o, ["Art. 28–29 (processor)"], ["gdpr_role"], role === undefined ? undefined : role !== "controller", "Acting as processor for some data.", "Controller only.");
  if (role === "processor") {
    for (const ref of ["Art. 5", "Art. 6", "Art. 7", "Art. 12–14", "Art. 15–20", "Art. 21", "Art. 22", "Art. 24–25", "Art. 35"]) {
      o[ref] = { status: "conditional_inactive", qs: ["gdpr_role"], reason: "Controller obligation; as processor you assist the controller under Art. 28(3)." };
    }
  } else {
    const bases = h.known("gdpr_bases") ? (h.v("gdpr_bases") as string[]) : undefined;
    gate(o, ["Art. 7"], ["gdpr_bases"], bases && bases.includes("consent"), "Consent is relied on.", "Consent not relied on.");
    const auto = h.known("gdpr_automated") ? h.is("gdpr_automated", "yes") : undefined;
    gate(o, ["Art. 22"], ["gdpr_automated"], auto, "Solely automated significant decisions made.", "No solely automated significant decisions.");
  }
  const children = h.known("a3_data_types") ? h.has("a3_data_types", "children") : undefined;
  gate(o, ["Art. 8"], ["a3_data_types"], children, "Children's data processed.", "No children's data.");
  const special = h.known("a3_data_types") ? h.has("a3_data_types", "health", "biometric") : undefined;
  gate(o, ["Art. 9"], ["a3_data_types"], special, "Health or biometric data processed.", "No special category data reported.");
  const noEstablishment = h.known("a1_incorporation") || h.known("a1_eu_establishment")
    ? !(h.is("a1_incorporation", "eu") || h.is("a1_eu_establishment", "yes"))
    : undefined;
  gate(o, ["Art. 27"], ["a1_incorporation", "a1_eu_establishment"], noEstablishment, "No EU establishment: representative required unless the Art. 27(2) exemption applies.", "EU establishment present.");
  const procs = h.known("a3_uses_processors") ? h.is("a3_uses_processors", "yes") : undefined;
  gate(o, ["Art. 28 (controller)"], ["a3_uses_processors"], procs, "Processors engaged.", "No processors engaged.");
  o["Art. 30"] = { status: "conditional_active", qs: ["a4_headcount"], reason: "Records of processing are required; the <250 employee exemption rarely holds for regular processing." };
  o["Art. 34"] = { status: "conditional_active", qs: [], reason: "Applies whenever a breach is likely to result in high risk; a process must exist beforehand." };
  const highRisk = h.known("gdpr_high_risk") ? h.has("gdpr_high_risk", "large_scale_special", "systematic_monitoring", "new_tech") : undefined;
  if (role !== "processor") gate(o, ["Art. 35"], ["gdpr_high_risk"], highRisk, "High-risk processing indicators present.", "No high-risk indicators; screen new processing for DPIA need.");
  const dpo = h.known("gdpr_high_risk") ? h.has("gdpr_high_risk", "large_scale_special", "systematic_monitoring") : undefined;
  gate(o, ["Art. 37–39"], ["gdpr_high_risk"], dpo, "Core activities involve large-scale monitoring or special category data.", "DPO not mandatory; voluntary appointment possible.");
  const transfers = h.known("a3_transfers") || h.known("a4_infra_regions")
    ? h.has("a3_transfers", "out_of_eea") || h.has("a4_infra_regions", "india", "us", "other")
    : undefined;
  gate(o, ["Art. 44–49"], ["a3_transfers", "a4_infra_regions"], transfers, "Personal data leaves the EEA.", "No transfers outside the EEA.");
  return o;
}

export interface CustomRequirement {
  id: number;
  framework_id: string;
  ref: string;
  title: string;
  owner: string | null;
  evidence_expectation: string | null;
  test_procedure: string | null;
  origin: string | null;
  tailors_ref: string | null;
}

export interface ModulationResult {
  framework_id: string;
  questions: Question[];
  requirements: RequirementApplicability[];
  saq?: SaqSelection & { approx_count: number; approx_count_saq_d: number };
  summary: Record<RequirementStatus | "in_assessment" | "excluded", number>;
}

function triggerFor(q: string, answers: AnswerMap): Trigger | null {
  const a = answers[q];
  const question = LAYER_B_BY_ID[q] ?? LAYER_A_BY_ID[q];
  if (!a || !question) return null;
  return { question_id: q, question: question.text, answer: a.unknown ? "I don't know" : formatAnswer(question, a.value) };
}

export function modulate(
  frameworkId: string,
  answers: AnswerMap,
  exclusions: Map<string, ExclusionRecord> = new Map(),
  custom: CustomRequirement[] = [],
): ModulationResult {
  const catalog = CATALOGS[frameworkId];
  if (!catalog) throw new Error(`No requirement catalog for ${frameworkId}`);
  const h = new H(answers);
  let mods: Record<string, Mod> = {};
  let saq: ModulationResult["saq"];
  if (frameworkId === "iso27001") mods = modIso(h);
  if (frameworkId === "soc2") mods = modSoc2(h);
  if (frameworkId === "dpdp") mods = modDpdp(h);
  if (frameworkId === "gdpr") mods = modGdpr(h);
  if (frameworkId === "pci_dss") {
    const r = modPci(h);
    mods = r.mods;
    saq = { ...r.saq, approx_count: SAQ_APPROX_COUNT[r.saq.saq], approx_count_saq_d: SAQ_APPROX_COUNT.D };
  }

  const requirements: RequirementApplicability[] = catalog.map((req) => {
    const m = mods[req.ref];
    const status = m?.status ?? req.base;
    const reason = m?.reason ?? (
      req.base === "mandatory" ? "Always required; cannot be excluded."
        : req.base === "optional" ? "Optional; not elected."
          : "Baseline control — applicable unless the risk assessment supports exclusion."
    );
    const exclusion = exclusions.get(req.ref);
    const elected = m?.elected ?? false;
    const live = status === "mandatory" || status === "conditional_active" || (status === "optional" && elected);
    const { saq: _saq, approx_sub_requirements: _n, ...plain } = req as Requirement & { saq?: unknown; approx_sub_requirements?: unknown };
    return {
      ...plain,
      status,
      reason,
      triggered_by: (m?.qs ?? []).map((q) => triggerFor(q, answers)).filter((t): t is Trigger => t !== null),
      source: "native" as const,
      elected,
      excluded: !!exclusion,
      exclusion,
      in_assessment: live && !exclusion,
    };
  });

  for (const c of custom.filter((x) => x.framework_id === frameworkId)) {
    requirements.push({
      framework_id: frameworkId, ref: c.ref, title: c.title,
      category: c.tailors_ref ? `Tailored from ${c.tailors_ref}` : "Custom requirements",
      tier: "justification_required", base: "conditional_active", status: "conditional_active",
      reason: c.origin ? `Custom requirement — source: ${c.origin}` : "Custom requirement",
      triggered_by: [], source: "custom", excluded: exclusions.has(c.ref), exclusion: exclusions.get(c.ref),
      in_assessment: !exclusions.has(c.ref),
    });
  }

  const summary = { mandatory: 0, conditional_active: 0, conditional_inactive: 0, optional: 0, in_assessment: 0, excluded: 0 };
  for (const r of requirements) {
    summary[r.status]++;
    if (r.in_assessment) summary.in_assessment++;
    if (r.excluded) summary.excluded++;
  }

  return {
    framework_id: frameworkId,
    questions: LAYER_B.filter((q) => q.framework === frameworkId && isVisible(q.show_if, answers)),
    requirements,
    saq,
    summary,
  };
}
