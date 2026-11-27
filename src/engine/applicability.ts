import { FRAMEWORK_BY_ID, LEGAL_DISCLAIMER } from "../catalog/frameworks.ts";
import { LAYER_A, LAYER_A_BY_ID } from "../catalog/questions.ts";
import type { AnswerMap, AnswerValue, Determination, Question, Trigger } from "../types.ts";
import { isVisible } from "./conditions.ts";

export function formatAnswer(q: Question | undefined, value: AnswerValue): string {
  if (value === null) return "—";
  const label = (v: string) => q?.options?.find((o) => o.value === v)?.label ?? v;
  if (Array.isArray(value)) return value.map(label).join(", ") || "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return label(value);
}

class Ctx {
  private cited: Trigger[] = [];
  readonly open: Set<string> = new Set();

  constructor(private answers: AnswerMap) {}

  /** Returns the answer value, or undefined when unanswered, "I don't know", or hidden by branching. */
  val(q: string): AnswerValue | undefined {
    const a = this.answers[q];
    const question = LAYER_A_BY_ID[q];
    if (question && !isVisible(question.show_if, this.answers)) return undefined;
    if (!a || a.unknown || a.value === null || (Array.isArray(a.value) && a.value.length === 0)) {
      this.open.add(q);
      return undefined;
    }
    return a.value;
  }

  known(q: string): boolean {
    return this.val(q) !== undefined;
  }

  is(q: string, v: string): boolean {
    return this.val(q) === v;
  }

  has(q: string, ...vs: string[]): boolean {
    const x = this.val(q);
    return Array.isArray(x) && vs.some((v) => x.includes(v));
  }

  str(q: string): string {
    const x = this.val(q);
    return typeof x === "string" ? x : "";
  }

  cite(...qs: string[]): void {
    for (const q of qs) {
      const a = this.answers[q];
      if (!a || this.cited.some((c) => c.question_id === q)) continue;
      const question = LAYER_A_BY_ID[q];
      this.cited.push({
        question_id: q,
        question: question?.text ?? q,
        answer: a.unknown ? "I don't know" : formatAnswer(question, a.value),
      });
    }
  }

  triggers(): Trigger[] {
    return this.cited;
  }
}

type Partial = Omit<Determination, "framework_id" | "framework" | "version" | "triggered_by" | "open_inputs" | "requires_human_review" | "review_reason" | "derived"> & {
  derived?: Determination["derived"];
  review_reason?: string;
};

interface Rule {
  id: string;
  inputs: string[];
  run(c: Ctx): Partial;
}

const undetermined = (what: string): Partial => ({
  status: "undetermined",
  obligation: "none",
  basis: "insufficient information",
  confidence: "low",
  rationale: `Cannot determine applicability until ${what} is answered.`,
});

const notApplicable = (rationale: string, confidence: Partial["confidence"] = "high"): Partial => ({
  status: "not_applicable",
  obligation: "none",
  basis: "no trigger present",
  confidence,
  rationale,
});

const hasCert = (c: Ctx, re: RegExp) => re.test(c.str("a4_certifications"));

const contractualRule = (id: string, demand: string, certRe: RegExp, name: string): Rule => ({
  id,
  inputs: ["a4_customer_demands", "a4_certifications"],
  run(c) {
    if (c.has("a4_customer_demands", demand)) {
      c.cite("a4_customer_demands");
      return {
        status: "applicable", obligation: "contractual", basis: "driver = contractual (customer / investor demand)",
        confidence: "high", rationale: `Customers or investors request ${name}.`,
      };
    }
    if (hasCert(c, certRe)) {
      c.cite("a4_certifications");
      return {
        status: "applicable", obligation: "voluntary", basis: "driver = existing certification to maintain",
        confidence: "medium", rationale: `An existing ${name} certification/attestation was reported; maintaining it keeps the framework in play.`,
      };
    }
    if (!c.known("a4_customer_demands")) return undetermined("customer demand for certifications");
    c.cite("a4_customer_demands");
    return notApplicable(`No customer or investor demand for ${name} and no existing certification reported.`);
  },
});

export const RULES: Rule[] = [
  {
    id: "gdpr",
    inputs: ["a1_incorporation", "a1_eu_establishment", "a1_eu_offering", "a1_eu_monitoring", "a3_data_types", "a3_volume", "a3_processor_for_others", "a3_uses_processors", "a3_transfers", "a4_headcount", "a4_infra_regions"],
    run(c) {
      const establishment = c.is("a1_eu_establishment", "yes") || c.is("a1_incorporation", "eu");
      const offering = c.is("a1_eu_offering", "yes");
      const monitoring = c.is("a1_eu_monitoring", "yes");
      const derived: Determination["derived"] = {};
      if (establishment || offering || monitoring) {
        const arts: string[] = [];
        if (establishment) { arts.push("Art. 3(1)"); c.cite("a1_incorporation", "a1_eu_establishment"); }
        if (offering) { arts.push("Art. 3(2)(a)"); c.cite("a1_customer_countries", "a1_eu_offering"); }
        if (monitoring) { arts.push("Art. 3(2)(b)"); c.cite("a1_eu_monitoring"); }
        derived.territorial_basis = arts;
        derived.art27_representative_required = !establishment;
        if (c.is("a3_processor_for_others", "yes")) { derived.role = "processor (at least in part)"; c.cite("a3_processor_for_others"); }
        if (c.has("a3_data_types", "health", "biometric")) { derived.special_category_data = true; c.cite("a3_data_types"); }
        if (c.has("a3_transfers", "out_of_eea") || c.has("a4_infra_regions", "india", "us", "other")) {
          derived.chapter_v_transfers_likely = true;
          c.cite("a3_transfers", "a4_infra_regions");
        }
        return {
          status: "applicable", obligation: "mandatory", basis: `driver = legal (${arts.join(", ")})`,
          confidence: establishment ? "high" : "medium", derived,
          rationale: `GDPR territorial scope met via ${arts.join(", ")}.${!establishment ? " No EU establishment, so an Art. 27 EU representative is likely required." : ""}`,
          review_reason: offering && !establishment
            ? "Whether services are 'offered' to EU individuals under Art. 3(2)(a) turns on targeting evidence (language, currency, marketing), which the questionnaire only approximates."
            : undefined,
        };
      }
      const unresolved = ["a1_eu_monitoring"].filter((q) => !c.known(q));
      if (unresolved.length) return undetermined("EU monitoring / offering");
      c.cite("a1_eu_monitoring", "a1_customer_countries");
      return notApplicable("No EU establishment, no offering to EU individuals, and no monitoring of EU behaviour reported.", "medium");
    },
  },
  {
    id: "uk_gdpr",
    inputs: ["a1_incorporation", "a1_operating_countries", "a1_customer_countries", "a1_eu_offering"],
    run(c) {
      const ukEstablishment = c.is("a1_incorporation", "uk") || c.has("a1_operating_countries", "uk");
      const ukOffering = c.has("a1_customer_countries", "uk") && c.is("a1_eu_offering", "yes");
      if (ukEstablishment || ukOffering) {
        c.cite("a1_incorporation", "a1_operating_countries", "a1_customer_countries", "a1_eu_offering");
        return {
          status: "likely_applicable", obligation: "mandatory", basis: "driver = legal (UK GDPR Art. 3)",
          confidence: "medium",
          rationale: ukEstablishment ? "UK presence reported." : "UK customers and an offering to UK individuals reported.",
          derived: { uk_representative_required: !ukEstablishment },
        };
      }
      if (!c.known("a1_customer_countries")) return undetermined("customer locations");
      c.cite("a1_customer_countries");
      return notApplicable("No UK presence or UK customers reported.");
    },
  },
  {
    id: "dpdp",
    inputs: ["a1_incorporation", "a1_operating_countries", "a1_customer_countries", "a3_data_types", "a3_volume", "a3_processor_for_others", "a3_uses_processors", "a3_transfers", "a4_infra_regions"],
    run(c) {
      const inIndia = c.is("a1_incorporation", "india") || c.has("a1_operating_countries", "india") || c.has("a4_infra_regions", "india");
      const indianPrincipals = c.has("a1_customer_countries", "india");
      if (!inIndia && !indianPrincipals) {
        if (!c.known("a1_customer_countries") || !c.known("a1_operating_countries")) return undetermined("operating and customer countries");
        c.cite("a1_incorporation", "a1_operating_countries", "a1_customer_countries");
        return notApplicable("No processing within India and no offering to Data Principals in India reported.");
      }
      const derived: Determination["derived"] = {};
      const sections: string[] = [];
      if (inIndia) { sections.push("s.3(a)"); c.cite("a1_incorporation", "a1_operating_countries", "a4_infra_regions"); }
      if (indianPrincipals) { sections.push("s.3(b)"); c.cite("a1_customer_countries"); }
      let review: string | undefined;
      if (c.has("a3_data_types", "children")) { derived.children_obligations_s9 = true; c.cite("a3_data_types"); }
      if (c.is("a3_volume", "1m_10m") || c.is("a3_volume", "gt_10m") || c.has("a3_data_types", "health", "biometric", "financial", "children")) {
        derived.sdf_signal = true;
        c.cite("a3_volume", "a3_data_types");
        review = "Volume or sensitivity suggests possible Significant Data Fiduciary notification under s.10; SDF status is set by government notification, not self-assessment.";
      }
      if (c.is("a3_processor_for_others", "yes")) { derived.data_processor_role = true; c.cite("a3_processor_for_others"); }
      if (c.has("a3_transfers", "out_of_india")) { derived.cross_border_s16 = true; c.cite("a3_transfers"); }
      const employeeOnly = c.has("a3_data_types", "employee_only");
      return {
        status: "applicable", obligation: "mandatory", basis: `driver = legal (DPDP ${sections.join(", ")})`,
        confidence: sections.includes("s.3(a)") ? "high" : "medium", derived,
        rationale: `Digital personal data processed ${inIndia ? "within India" : "in connection with offering goods/services to Data Principals in India"}.${employeeOnly ? " Employee data is in scope; s.7(i) legitimate uses may cover much of it." : ""}`,
        review_reason: review,
      };
    },
  },
  {
    id: "pci_dss",
    inputs: ["a4_card_acceptance", "a4_card_volume", "a3_data_types", "a3_processor_for_others", "a4_certifications"],
    run(c) {
      const method = c.str("a4_card_acceptance");
      const cardData = c.has("a3_data_types", "card");
      if (!method && !cardData) return undetermined("how card payments are accepted");
      if (method === "none" && !cardData) {
        c.cite("a4_card_acceptance");
        return notApplicable("No card acceptance and no card data processed.");
      }
      c.cite("a4_card_acceptance", "a3_data_types");
      const derived: Determination["derived"] = {};
      const vol = c.str("a4_card_volume");
      if (vol) {
        c.cite("a4_card_volume");
        derived.merchant_level = { gt_6m: 1, "1m_6m": 2, "20k_1m": 3, lt_20k: 4 }[vol] ?? "unknown";
      }
      const serviceProvider = c.is("a3_processor_for_others", "yes") && cardData;
      if (serviceProvider) c.cite("a3_processor_for_others");
      const saq: Record<string, string> = {
        redirect: "SAQ A",
        hosted_fields: "SAQ A (all fields in TPSP iframe) or SAQ A-EP (page scripts / direct post)",
        servers_touch: "SAQ D",
        terminals: "SAQ B, B-IP, C, C-VT or P2PE depending on terminal setup",
        none: "SAQ D (card data processed outside a payment flow)",
      };
      derived.likely_saq = serviceProvider ? "SAQ D for Service Providers / ROC" : derived.merchant_level === 1 ? "ROC by QSA (Level 1)" : saq[method] ?? "unknown";
      const review = method === "hosted_fields"
        ? "SAQ eligibility depends on iframe implementation details not captured by the questionnaire."
        : method === "terminals" ? "SAQ type depends on terminal connectivity and P2PE validation." : undefined;
      return {
        status: "applicable", obligation: "contractual", basis: "driver = contractual (card brand rules via acquirer)",
        confidence: review ? "medium" : "high", derived, review_reason: review,
        rationale: "The entity accepts card payments or handles cardholder data, so card-brand rules require PCI DSS validation.",
      };
    },
  },
  {
    id: "rbi",
    inputs: ["a2_licences", "a2_nbfc_layer"],
    run(c) {
      if (!c.known("a2_licences")) return undetermined("licences held");
      const rbi = ((c.val("a2_licences") as string[]) ?? []).filter((l) => l.startsWith("rbi_"));
      if (!rbi.length) { c.cite("a2_licences"); return notApplicable("No RBI licence or registration reported.", "medium"); }
      c.cite("a2_licences");
      const derived: Determination["derived"] = { entity_types: rbi.map((l) => l.slice(4)) };
      let status: Determination["status"] = "applicable";
      let review: string | undefined;
      if (rbi.includes("rbi_nbfc")) {
        if (c.known("a2_nbfc_layer")) { derived.sbr_layer = c.str("a2_nbfc_layer"); c.cite("a2_nbfc_layer"); }
        else review = "NBFC Scale Based Regulation layer unknown; the applicable IT and cyber directions differ by layer.";
      }
      return {
        status, obligation: "mandatory", basis: "driver = regulatory (RBI licence)", confidence: review ? "medium" : "high",
        derived, review_reason: review,
        rationale: "An RBI-regulated licence is held; applicable Master Directions are resolved from the (entity type, tier) lookup table.",
      };
    },
  },
  {
    id: "sebi",
    inputs: ["a2_licences"],
    run(c) {
      if (!c.known("a2_licences")) return undetermined("licences held");
      c.cite("a2_licences");
      const sebi = ((c.val("a2_licences") as string[]) ?? []).filter((l) => l.startsWith("sebi_"));
      if (!sebi.length) return notApplicable("No SEBI registration reported.", "medium");
      return {
        status: "applicable", obligation: "mandatory", basis: "driver = regulatory (SEBI registration)", confidence: "high",
        derived: { regulated_entity_types: sebi.map((l) => l.slice(5)) },
        rationale: "SEBI-registered intermediary; the Cybersecurity and Cyber Resilience Framework applies with a category determined by entity type and size.",
        review_reason: "CSCRF category (Market Infrastructure Institution / Qualified / Mid-size / Small-size / Self-certification) needs confirmation.",
      };
    },
  },
  {
    id: "irdai",
    inputs: ["a2_licences"],
    run(c) {
      if (!c.known("a2_licences")) return undetermined("licences held");
      c.cite("a2_licences");
      const ins = ((c.val("a2_licences") as string[]) ?? []).filter((l) => l.startsWith("irdai_"));
      if (!ins.length) return notApplicable("No IRDAI registration reported.", "medium");
      return {
        status: "applicable", obligation: "mandatory", basis: "driver = regulatory (IRDAI registration)", confidence: "high",
        derived: { regulated_entity_types: ins.map((l) => l.slice(6)) },
        rationale: "IRDAI-regulated entity; IRDAI Information and Cyber Security Guidelines apply.",
      };
    },
  },
  {
    id: "ifsca",
    inputs: ["a2_licences"],
    run(c) {
      if (!c.known("a2_licences")) return undetermined("licences held");
      c.cite("a2_licences");
      if (!c.has("a2_licences", "ifsca", "nhb", "other")) return notApplicable("No IFSCA, NHB, or other regulator registration reported.", "medium");
      return {
        status: "likely_applicable", obligation: "mandatory", basis: "driver = regulatory", confidence: "low",
        rationale: "A registration with IFSCA, NHB, or another regulator was reported; the specific directions need identification.",
        review_reason: "Regulator and entity category must be confirmed manually.",
      };
    },
  },
  {
    id: "pmla",
    inputs: ["a2_pmla", "a2_licences"],
    run(c) {
      const reLicences = ["rbi_bank", "rbi_nbfc", "rbi_pa", "rbi_ppi", "sebi_broker", "sebi_dp", "sebi_amc", "sebi_rta", "irdai_insurer", "irdai_broker"];
      const impliedByLicence = c.has("a2_licences", ...reLicences);
      if (c.is("a2_pmla", "yes")) {
        c.cite("a2_pmla");
        return { status: "applicable", obligation: "mandatory", basis: "driver = legal (PMLA s.2(1)(wa))", confidence: "high", rationale: "Self-reported PMLA reporting entity." };
      }
      if (impliedByLicence) {
        c.cite("a2_pmla", "a2_licences");
        return {
          status: "likely_applicable", obligation: "mandatory", basis: "driver = legal (licence category is ordinarily a reporting entity)", confidence: "medium",
          rationale: "The licences held are categories that are ordinarily PMLA reporting entities, which conflicts with or supplements the direct answer.",
          review_reason: "Licence category normally makes the entity a reporting entity; the answer to the PMLA question should be verified.",
        };
      }
      if (!c.known("a2_pmla")) return undetermined("PMLA reporting entity status");
      c.cite("a2_pmla");
      return notApplicable("Not a PMLA reporting entity and no licence that would ordinarily make it one.", "medium");
    },
  },
  {
    id: "sox_itgc",
    inputs: ["a2_listed"],
    run(c) {
      if (!c.known("a2_listed")) return undetermined("listing status");
      c.cite("a2_listed");
      const v = c.str("a2_listed");
      if (v === "listed_us") return { status: "applicable", obligation: "mandatory", basis: "driver = legal (SOX s.404, US listing)", confidence: "high", rationale: "US-listed issuer; ITGCs support ICFR under SOX 404." };
      if (v === "preparing_us") return { status: "likely_applicable", obligation: "mandatory", basis: "driver = legal (upcoming US listing)", confidence: "medium", rationale: "Preparing for a US listing; SOX readiness is typically required before the first annual report.", review_reason: "Timing depends on filer status and IPO date." };
      if (v === "listed_india" || v === "preparing_india") {
        return notApplicable("Indian listing does not trigger SOX. Internal financial controls under Companies Act s.134(5)(e) and SEBI LODR apply instead, and ITGCs remain relevant to them.", "high");
      }
      if (v === "listed_other") return { status: "undetermined", obligation: "none", basis: "listing venue unclear", confidence: "low", rationale: "Listed or preparing to list outside the US and India; the applicable ICFR regime needs identification.", review_reason: "Identify exchange and home-country ICFR regime." };
      return notApplicable("Not listed and not preparing to list.");
    },
  },
  {
    id: "glba",
    inputs: ["a3_data_types", "a1_operating_countries", "a1_customer_countries"],
    run(c) {
      const us = c.has("a1_operating_countries", "us") || c.has("a1_customer_countries", "us");
      if (!c.known("a3_data_types")) return undetermined("data types processed");
      if (c.has("a3_data_types", "financial") && us) {
        c.cite("a3_data_types", "a1_operating_countries", "a1_customer_countries");
        return {
          status: "likely_applicable", obligation: "mandatory", basis: "driver = legal (GLBA, if a 'financial institution')", confidence: "low",
          rationale: "Financial data combined with a US footprint; GLBA applies only if the entity is significantly engaged in financial activities, or flows down as a service-provider obligation.",
          review_reason: "Whether the entity is a GLBA 'financial institution' or a service provider to one requires legal analysis.",
        };
      }
      c.cite("a3_data_types");
      return notApplicable("No financial data with a US footprint.", "medium");
    },
  },
  {
    id: "hipaa",
    inputs: ["a3_data_types", "a1_operating_countries", "a1_customer_countries"],
    run(c) {
      const us = c.has("a1_operating_countries", "us") || c.has("a1_customer_countries", "us");
      if (!c.known("a3_data_types")) return undetermined("data types processed");
      if (c.has("a3_data_types", "health") && us) {
        c.cite("a3_data_types", "a1_operating_countries", "a1_customer_countries");
        return {
          status: "likely_applicable", obligation: "mandatory", basis: "driver = legal (covered entity or business associate)", confidence: "low",
          rationale: "Health data with a US footprint; HIPAA applies to covered entities and their business associates.",
          review_reason: "Covered entity / business associate status (BAA in place?) must be confirmed.",
        };
      }
      c.cite("a3_data_types");
      return notApplicable("No health data with a US footprint.", "medium");
    },
  },
  {
    id: "swift_csp",
    inputs: ["a4_swift"],
    run(c) {
      if (c.is("a4_swift", "yes")) {
        c.cite("a4_swift");
        return { status: "applicable", obligation: "contractual", basis: "driver = contractual (SWIFT user obligations)", confidence: "high", rationale: "Connected to SWIFT; annual CSCF attestation is mandatory for SWIFT users." };
      }
      if (c.is("a4_swift", "no")) { c.cite("a4_swift"); return notApplicable("Not connected to SWIFT."); }
      return notApplicable("No licence type that would ordinarily connect to SWIFT.", "medium");
    },
  },
  {
    id: "dora",
    inputs: ["a4_eu_fin_ict", "a1_customer_countries"],
    run(c) {
      if (c.is("a4_eu_fin_ict", "yes")) {
        c.cite("a4_eu_fin_ict");
        return {
          status: "likely_applicable", obligation: "contractual", basis: "driver = contractual flow-down (DORA Art. 28–30)", confidence: "medium",
          rationale: "ICT services to EU financial entities; DORA contractual provisions flow down, and direct oversight applies if designated a critical ICT third-party provider.",
          review_reason: "Confirm whether services support critical or important functions and whether CTPP designation is possible.",
        };
      }
      if (c.is("a4_eu_fin_ict", "no")) { c.cite("a4_eu_fin_ict"); return notApplicable("No ICT services to EU financial entities."); }
      if (c.has("a1_customer_countries", "eu")) return undetermined("whether any EU customers are financial entities");
      c.cite("a1_customer_countries");
      return notApplicable("No EU customers reported.", "medium");
    },
  },
  contractualRule("iso27001", "iso27001", /iso\s*\/?\s*(iec)?\s*27001/i, "ISO 27001"),
  contractualRule("soc2", "soc2", /soc\s*2/i, "SOC 2"),
  contractualRule("soc1", "soc1", /soc\s*1|ssae/i, "SOC 1"),
  contractualRule("hitrust", "hitrust", /hitrust/i, "HITRUST"),
];

/** Non-framework rules: the question feeds an assessment-level note rather than a framework decision. */
export const META_RULES: { id: string; inputs: string[]; note(c: Ctx): string | null }[] = [
  { id: "meta_entity", inputs: ["a1_entity_name"], note: (c) => (c.str("a1_entity_name") ? `Entity: ${c.str("a1_entity_name")}` : null) },
  { id: "meta_multi_entity", inputs: ["a1_group_entities"], note: (c) => (c.is("a1_group_entities", "yes") ? "Group entities share systems or data: decide whether this is a multi-entity assessment and state scope boundaries explicitly." : null) },
  { id: "meta_sizing", inputs: ["a4_headcount"], note: (c) => (c.is("a4_headcount", "lt_50") ? "Small organisation: favour lightweight, consolidated policies; GDPR Art. 30(5) exemption rarely applies in practice." : null) },
  { id: "meta_infrastructure", inputs: ["a4_infrastructure"], note: (c) => (c.has("a4_infrastructure", "on_prem") ? "On-premises infrastructure: physical and environmental controls will be in play." : c.known("a4_infrastructure") ? "Cloud-hosted: shared-responsibility and cloud-provider attestations become key evidence." : null) },
];

export function runApplicability(answers: AnswerMap): { determinations: Determination[]; notes: string[] } {
  const determinations = RULES.map((rule) => {
    const c = new Ctx(answers);
    const fw = FRAMEWORK_BY_ID[rule.id];
    const r = rule.run(c);
    const legal = fw.legal_applicability && r.status !== "not_applicable";
    const reasons = [r.review_reason, legal ? LEGAL_DISCLAIMER : undefined].filter(Boolean);
    return {
      framework_id: fw.id,
      framework: fw.name,
      version: fw.version,
      status: r.status,
      obligation: r.obligation,
      basis: r.basis,
      triggered_by: c.triggers(),
      derived: r.derived ?? {},
      confidence: r.confidence,
      requires_human_review: reasons.length > 0 || r.status === "undetermined",
      review_reason: reasons.join(" ") || null,
      rationale: r.rationale,
      open_inputs: rule.inputs.filter((q) => c.open.has(q)),
    } satisfies Determination;
  });
  const notes = META_RULES.map((m) => m.note(new Ctx(answers))).filter((n): n is string => n !== null);
  return { determinations, notes };
}

export function visibleLayerA(answers: AnswerMap): Question[] {
  return LAYER_A.filter((q) => isVisible(q.show_if, answers));
}
