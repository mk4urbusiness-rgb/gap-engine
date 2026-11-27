import { describe, expect, test } from "bun:test";
import { LAYER_B } from "../src/catalog/modulators.ts";
import { LAYER_A } from "../src/catalog/questions.ts";
import { META_RULES, RULES, runApplicability, visibleLayerA } from "../src/engine/applicability.ts";
import { CATALOGS, modulate } from "../src/engine/modulation.ts";
import { validateExclusion } from "../src/engine/tailoring.ts";
import type { AnswerMap, AnswerValue } from "../src/types.ts";

const answers = (vals: Record<string, AnswerValue | "?">): AnswerMap =>
  Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, {
    question_id: k, value: v === "?" ? null : v, unknown: v === "?", provenance: "manual" as const, note: null, updated_at: new Date().toISOString(),
  }]));

const det = (a: AnswerMap, fw: string) => runApplicability(a).determinations.find((d) => d.framework_id === fw)!;

// Indian SaaS startup selling to EU customers, card payments via hosted fields.
const SAAS = answers({
  a1_incorporation: "india",
  a1_operating_countries: ["india"],
  a1_customer_countries: ["india", "eu", "us"],
  a1_eu_offering: "yes",
  a1_eu_monitoring: "yes",
  a2_licences: ["none"],
  a2_listed: "no",
  a2_pmla: "no",
  a3_data_types: ["customer_personal"],
  a3_volume: "100k_1m",
  a3_processor_for_others: "no",
  a3_uses_processors: "yes",
  a3_transfers: ["out_of_eea"],
  a4_card_acceptance: "hosted_fields",
  a4_card_volume: "20k_1m",
  a4_customer_demands: ["soc2", "iso27001"],
  a4_infra_regions: ["india"],
});

describe("question bank integrity", () => {
  const ruleIds = new Set([...RULES.map((r) => r.id), ...META_RULES.map((r) => r.id)]);
  const ruleInputs = new Set([...RULES, ...META_RULES].flatMap((r) => r.inputs));

  test("every Layer A question feeds at least one existing rule", () => {
    for (const q of LAYER_A) {
      expect(q.feeds_rules.length, `${q.id} is an orphan`).toBeGreaterThan(0);
      for (const r of q.feeds_rules) expect(ruleIds.has(r), `${q.id} feeds unknown rule ${r}`).toBe(true);
    }
  });

  test("every rule input is a real question, and every question is some rule's input", () => {
    const ids = new Set(LAYER_A.map((q) => q.id));
    for (const i of ruleInputs) expect(ids.has(i), `rule input ${i} is not a question`).toBe(true);
    for (const q of LAYER_A) expect(ruleInputs.has(q.id), `${q.id} is not read by any rule`).toBe(true);
  });

  test("every Layer B question modulates something", () => {
    for (const q of LAYER_B) expect(q.affects?.length, `${q.id} affects nothing`).toBeGreaterThan(0);
  });

  test("question ids are unique", () => {
    const all = [...LAYER_A, ...LAYER_B].map((q) => q.id);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("branching", () => {
  test("follow-ups are hidden until the parent is answered", () => {
    const ids = visibleLayerA({}).map((q) => q.id);
    expect(ids).not.toContain("a2_nbfc_layer");
    expect(ids).not.toContain("a4_card_volume");
  });

  test("follow-ups appear when the parent triggers them, or is unknown", () => {
    expect(visibleLayerA(answers({ a2_licences: ["rbi_nbfc"] })).map((q) => q.id)).toContain("a2_nbfc_layer");
    expect(visibleLayerA(answers({ a2_licences: "?" })).map((q) => q.id)).toContain("a2_nbfc_layer");
    expect(visibleLayerA(answers({ a2_licences: ["sebi_broker"] })).map((q) => q.id)).not.toContain("a2_nbfc_layer");
  });
});

describe("applicability", () => {
  test("GDPR via Art. 3(2) with representative requirement, cited inputs and legal review flag", () => {
    const d = det(SAAS, "gdpr");
    expect(d.status).toBe("applicable");
    expect(d.derived.territorial_basis).toEqual(["Art. 3(2)(a)", "Art. 3(2)(b)"]);
    expect(d.derived.art27_representative_required).toBe(true);
    expect(d.requires_human_review).toBe(true);
    expect(d.triggered_by.map((t) => t.question_id)).toContain("a1_eu_offering");
  });

  test("PCI hosted fields → merchant level 3, A-EP-ish, needs review", () => {
    const d = det(SAAS, "pci_dss");
    expect(d.status).toBe("applicable");
    expect(d.obligation).toBe("contractual");
    expect(d.derived.merchant_level).toBe(3);
    expect(String(d.derived.likely_saq)).toContain("A-EP");
    expect(d.requires_human_review).toBe(true);
  });

  test("contractual frameworks carry no legal disclaimer", () => {
    const d = det(SAAS, "soc2");
    expect(d.status).toBe("applicable");
    expect(d.requires_human_review).toBe(false);
  });

  test("not applicable is a recorded finding with a reason", () => {
    const d = det(SAAS, "rbi");
    expect(d.status).toBe("not_applicable");
    expect(d.rationale.length).toBeGreaterThan(10);
  });

  test("unknown answers make a determination undetermined with open inputs", () => {
    const d = det(answers({ a4_card_acceptance: "?" }), "pci_dss");
    expect(d.status).toBe("undetermined");
    expect(d.open_inputs).toContain("a4_card_acceptance");
  });

  test("licence category overrides a 'no' PMLA answer to likely_applicable", () => {
    const d = det(answers({ a2_licences: ["rbi_pa"], a2_pmla: "no" }), "pmla");
    expect(d.status).toBe("likely_applicable");
    expect(d.requires_human_review).toBe(true);
  });

  test("Indian listing does not trigger SOX", () => {
    expect(det(answers({ a2_listed: "listed_india" }), "sox_itgc").status).toBe("not_applicable");
  });

  test("DPDP flags possible SDF on high volume", () => {
    const d = det({ ...SAAS, ...answers({ a3_volume: "gt_10m" }) }, "dpdp");
    expect(d.derived.sdf_signal).toBe(true);
  });
});

describe("modulation", () => {
  test("ISO clauses 4–10 are always mandatory and locked", () => {
    const r = modulate("iso27001", answers({ iso_physical: "none", iso_dev_inhouse: "no" }));
    const clauses = r.requirements.filter((x) => !x.ref.startsWith("A."));
    expect(clauses.length).toBe(25);
    expect(clauses.every((x) => x.status === "mandatory" && x.tier === "locked" && x.in_assessment)).toBe(true);
    expect(r.requirements.filter((x) => x.ref.startsWith("A.")).length).toBe(93);
  });

  test("fully remote proposes physical controls inactive but keeps remote-equipment controls", () => {
    const r = modulate("iso27001", answers({ iso_physical: "none" }));
    const s = (ref: string) => r.requirements.find((x) => x.ref === ref)!.status;
    expect(s("A.7.1")).toBe("conditional_inactive");
    expect(s("A.7.9")).toBe("conditional_active");
    expect(s("A.7.14")).toBe("conditional_active");
  });

  test("unanswered modulators keep requirements in scope", () => {
    const r = modulate("iso27001", {});
    expect(r.requirements.find((x) => x.ref === "A.8.25")!.status).toBe("conditional_active");
  });

  test("SOC 2: security always in; additional TSC only when elected", () => {
    const r = modulate("soc2", answers({ soc2_tsc: ["availability"] }));
    expect(r.requirements.filter((x) => x.ref.startsWith("CC")).every((x) => x.in_assessment)).toBe(true);
    expect(r.requirements.find((x) => x.ref === "A1.2")!.in_assessment).toBe(true);
    expect(r.requirements.find((x) => x.ref === "PI1.1")!.in_assessment).toBe(false);
    expect(r.requirements.find((x) => x.ref === "P1.1")!.in_assessment).toBe(false);
  });

  test("PCI SAQ selector: redirect → A, page scripts → A-EP, stored PAN → D, service provider → D-SP", () => {
    const saq = (v: Record<string, AnswerValue>) => modulate("pci_dss", answers({ pci_stores_pan: "no", pci_service_provider: "no", ...v })).saq!.saq;
    expect(saq({ a4_card_acceptance: "redirect" })).toBe("A");
    expect(saq({ a4_card_acceptance: "hosted_fields", pci_iframe: "page_scripts" })).toBe("A-EP");
    expect(saq({ a4_card_acceptance: "hosted_fields", pci_iframe: "all_iframe" })).toBe("A");
    expect(saq({ a4_card_acceptance: "redirect", pci_stores_pan: "yes" })).toBe("D");
    expect(saq({ a4_card_acceptance: "redirect", pci_service_provider: "yes" })).toBe("D-SP");
    expect(saq({ a4_card_acceptance: "terminals", pci_terminal: "p2pe" })).toBe("P2PE");
    const a = modulate("pci_dss", answers({ a4_card_acceptance: "redirect", pci_stores_pan: "no", pci_service_provider: "no" }));
    expect(a.requirements.find((x) => x.ref === "1")!.status).toBe("conditional_inactive");
  });

  test("DPDP processor-only role deactivates fiduciary duties", () => {
    const r = modulate("dpdp", answers({ dpdp_role: "processor" }));
    expect(r.requirements.find((x) => x.ref === "s.11")!.status).toBe("conditional_inactive");
    expect(r.requirements.find((x) => x.ref === "s.8(5)")!.in_assessment).toBe(true);
  });

  test("every catalog modulates without throwing on empty answers", () => {
    for (const fw of Object.keys(CATALOGS)) expect(modulate(fw, {}).requirements.length).toBeGreaterThan(0);
  });
});

describe("exclusion gate (C2)", () => {
  const iso = modulate("iso27001", {});
  const req = (ref: string) => iso.requirements.find((x) => x.ref === ref);
  const good = {
    justification: "The company is fully remote with no offices or data centres under its control; all production systems run on AWS whose physical controls are covered by its SOC 2 report.",
    approver: "Priya Menon", approval_date: "2026-09-10", review_date: "2027-09-10",
  };

  test("locked clauses cannot be excluded", () => {
    expect(validateExclusion(req("9.2"), good, "consultant")[0]).toContain("locked");
  });

  test("lazy justifications are rejected", () => {
    expect(validateExclusion(req("A.7.4"), { ...good, justification: "N/A" }, "consultant").join(" ")).toContain("N/A");
  });

  test("approver cannot be the recorder", () => {
    expect(validateExclusion(req("A.7.4"), { ...good, approver: "Consultant" }, "consultant").join(" ")).toContain("approver");
  });

  test("a well-formed exclusion passes the deterministic gate", () => {
    expect(validateExclusion(req("A.7.4"), good, "consultant")).toEqual([]);
  });
});

describe("regressions", () => {
  test("DORA is undetermined, not 'no EU customers', when EU customers exist but the ICT question is unanswered", () => {
    const d = det(answers({ a1_customer_countries: ["india", "eu"] }), "dora");
    expect(d.status).toBe("undetermined");
    expect(d.rationale).not.toContain("No EU customers");
    expect(det(answers({ a1_customer_countries: ["india"] }), "dora").status).toBe("not_applicable");
  });
});
