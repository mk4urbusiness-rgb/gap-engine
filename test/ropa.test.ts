import { describe, expect, test } from "bun:test";
import { ROPA_QUESTIONS, ROPA_SECTIONS, ROPA_TEMPLATE_VERSION } from "../src/catalog/ropa-questions.ts";
import { categoriesForDetectors, highestSensitivity } from "../src/catalog/data-categories.ts";
import { checkCompleteness, checkRegister, contradictionsWithLayerA, deriveFields, resolveQuestions, visibleQuestions } from "../src/engine/ropa.ts";
import { assessFlow } from "../src/engine/residency.ts";
import { canTransition, signatureStale } from "../src/engine/workflow.ts";
import { allowedValuesFor, parseAssets, parsePeople, peopleFromTasks, suggestAssets, suggestionToAnswers } from "../src/engine/seeding.ts";
import { detectorsForHeader, gstinValid, ibanValid, luhn, mask, scanText, verhoeff } from "../scanner/detect.ts";
import type { AnswerMap, AnswerValue } from "../src/types.ts";

const answers = (vals: Record<string, AnswerValue | "?">): AnswerMap =>
  Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, {
    question_id: k, value: v === "?" ? null : v, unknown: v === "?", provenance: "manual" as const, note: null, updated_at: new Date().toISOString(),
  }]));

const template = () => resolveQuestions([], []);

describe("ROPA questionnaire", () => {
  test("every question belongs to a known section and ids are unique", () => {
    const sections = new Set(ROPA_SECTIONS.map((s) => s.id));
    for (const q of ROPA_QUESTIONS) expect(sections.has(q.section), `${q.id} has section ${q.section}`).toBe(true);
    const ids = ROPA_QUESTIONS.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("mapped questions write distinct record fields", () => {
    const mapped = ROPA_QUESTIONS.filter((q) => q.maps_to).map((q) => q.maps_to!);
    expect(new Set(mapped).size).toBe(mapped.length);
    expect(mapped.length).toBeGreaterThan(20);
  });

  test("customisation hides, rewords and adds questions", () => {
    const resolved = resolveQuestions(
      [
        { question_id: "ropa_children", hidden: true, text_override: null, extra_options: null },
        { question_id: "ropa_purpose", hidden: false, text_override: "Why do we hold this data?", extra_options: null },
      ],
      [{ question_id: "ropa_cost_centre", section: "identification", text: "Which cost centre owns it?", help: null, type: "text", options: null, maps_to: "cost_centre", sort_order: 1 }],
    );
    expect(resolved.some((q) => q.id === "ropa_children")).toBe(false);
    expect(resolved.find((q) => q.id === "ropa_purpose")!.text).toBe("Why do we hold this data?");
    const custom = resolved.find((q) => q.id === "ropa_cost_centre")!;
    expect(custom.custom).toBe(true);
    expect(custom.section).toBe("identification");
  });

  test("branching hides the processor-only question for a controller record", () => {
    const visible = visibleQuestions(template(), answers({ ropa_record_type: "controller" })).map((q) => q.id);
    expect(visible).not.toContain("ropa_controller_name");
    const asProcessor = visibleQuestions(template(), answers({ ropa_record_type: "processor" })).map((q) => q.id);
    expect(asProcessor).toContain("ropa_controller_name");
  });

  test("completeness differs by record type", () => {
    const base = answers({
      ropa_name: "Payroll", ropa_department: "finance", ropa_record_type: "processor",
      ropa_data_categories: ["identity"], ropa_security_measures: ["access_control"],
    });
    const processor = checkCompleteness(template(), base, "processor");
    expect(processor.missing.map((m) => m.question_id)).toContain("ropa_controller_name");
    // A controller record does not need a controller name, but does need purpose and retention.
    const asController = checkCompleteness(template(), { ...base, ...answers({ ropa_record_type: "controller" }) }, "controller");
    const missing = asController.missing.map((m) => m.question_id);
    expect(missing).toContain("ropa_purpose");
    expect(missing).toContain("ropa_retention_period");
    expect(missing).not.toContain("ropa_controller_name");
  });

  test("answers become record fields, and unmapped answers are kept separately", () => {
    const questions = resolveQuestions([], [{ question_id: "ropa_note", section: "identification", text: "Anything else?", help: null, type: "text", options: null, maps_to: null, sort_order: 0 }]);
    const { fields, extra } = deriveFields(questions, answers({ ropa_purpose: "Pay staff", ropa_note: "Reviewed by legal" }));
    expect(fields.purpose).toBe("Pay staff");
    expect(extra.ropa_note.value).toBe("Reviewed by legal");
  });
});

describe("register checks", () => {
  const activity = (fields: Record<string, AnswerValue>, record_type: "controller" | "processor" = "controller") =>
    ({ ref: "R1", name: "Test", record_type, fields });

  test("consent without a withdrawal route is flagged", () => {
    const issues = checkRegister([activity({ lawful_basis: ["consent"] })]);
    expect(issues.some((i) => i.issue.includes("withdrawal"))).toBe(true);
  });

  test("a transfer with no mechanism is flagged", () => {
    expect(checkRegister([activity({ cross_border: "yes", transfer_mechanism: ["none_yet"] })])
      .some((i) => i.severity === "high" && i.issue.includes("transfer mechanism"))).toBe(true);
  });

  test("processor record without a named controller is flagged", () => {
    expect(checkRegister([activity({}, "processor")]).some((i) => i.issue.includes("controller"))).toBe(true);
  });

  test("retention that is not a period is flagged", () => {
    expect(checkRegister([activity({ retention_period: "as long as necessary" })]).some((i) => i.issue.includes("period"))).toBe(true);
    expect(checkRegister([activity({ retention_period: "8 years after closure" })]).some((i) => i.issue.includes("period"))).toBe(false);
  });

  test("a category in the ROPA that Layer A denied is a contradiction", () => {
    expect(contradictionsWithLayerA(["health", "contact"], ["customer_personal"])).toEqual(["health"]);
    expect(contradictionsWithLayerA(["health"], ["health"])).toEqual([]);
  });
});

describe("residency engine", () => {
  const flow = (o: string, d: string, extra: Partial<Parameters<typeof assessFlow>[0]> = {}) =>
    assessFlow({ origin_country: o, destination_country: d, data_categories: ["identity"], transfer_mechanism: null, ...extra });

  test("domestic flows engage no cross-border rule", () => {
    const r = flow("IN", "IN");
    expect(r.cross_border).toBe(false);
    expect(r.overall).toBe("allowed");
    expect(r.tia_required).toBe(false);
  });

  test("EEA to a non-adequate country needs Art. 46 safeguards and a TIA", () => {
    const r = flow("DE", "IN");
    expect(r.overall).toBe("allowed_with_safeguards");
    expect(r.tia_required).toBe(true);
    expect(r.results[0].citations.join(" ")).toContain("Art. 46");
  });

  test("EEA to an adequate country needs no transfer tool", () => {
    const r = flow("DE", "JP");
    expect(r.results.find((x) => x.regime === "GDPR Chapter V")!.outcome).toBe("allowed");
    expect(r.tia_required).toBe(false);
  });

  test("partial adequacy still demands review", () => {
    const r = flow("DE", "US");
    const gdpr = r.results.find((x) => x.regime === "GDPR Chapter V")!;
    expect(gdpr.outcome).toBe("allowed_with_safeguards");
    expect(gdpr.rationale).toContain("Data Privacy Framework");
  });

  test("EEA to EEA is not a restricted transfer", () => {
    expect(flow("DE", "NL").overall).toBe("allowed");
  });

  test("UK transfers use the IDTA rather than SCCs", () => {
    const r = flow("GB", "IN");
    expect(r.results.find((x) => x.regime === "UK GDPR transfers")!.required_mechanisms.join(" ")).toContain("IDTA");
  });

  test("DPDP permits transfers by default but says so explicitly", () => {
    const r = flow("IN", "SG");
    const dpdp = r.results.find((x) => x.regime === "DPDP s.16")!;
    expect(dpdp.outcome).toBe("allowed");
    expect(dpdp.requires_human_review).toBe(true);
  });

  test("RBI payment localisation fires only for a licensed payment entity", () => {
    const withLicence = flow("IN", "US", { data_categories: ["payment_card"], licences: ["rbi_nbfc"] });
    expect(withLicence.overall).toBe("restricted");
    expect(withLicence.results.some((x) => x.regime.includes("RBI"))).toBe(true);

    const withoutLicence = flow("IN", "US", { data_categories: ["payment_card"], licences: [] });
    expect(withoutLicence.results.some((x) => x.regime.includes("RBI"))).toBe(false);
  });

  test("a recorded 'nothing in place' mechanism makes the transfer restricted", () => {
    const r = flow("DE", "IN", { transfer_mechanism: "none_yet" });
    expect(r.overall).toBe("restricted");
  });

  test("an unmodelled route is undetermined rather than allowed", () => {
    const r = flow("BR", "CN");
    expect(r.overall).toBe("undetermined");
    expect(r.results[0].requires_human_review).toBe(true);
  });
});

describe("workflow", () => {
  test("submission requires every required answer", () => {
    expect(canTransition("submit", "in_progress", { complete: false }).ok).toBe(false);
    expect(canTransition("submit", "in_progress", { complete: true }).ok).toBe(true);
  });

  test("only the signing authority signs, and only after approval", () => {
    expect(canTransition("sign", "approved", { role: "process_owner", complete: true }).ok).toBe(false);
    expect(canTransition("sign", "submitted", { role: "signing_authority", complete: true }).ok).toBe(false);
    expect(canTransition("sign", "approved", { role: "signing_authority", complete: true }).ok).toBe(true);
  });

  test("illegal transitions are refused with a readable reason", () => {
    const r = canTransition("approve", "draft", {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain("draft");
  });

  test("editing after signature invalidates it", () => {
    expect(signatureStale("abc", "abc")).toBe(false);
    expect(signatureStale("abc", "def")).toBe(true);
    expect(signatureStale(null, "def")).toBe(false);
  });
});

describe("detectors", () => {
  test("Aadhaar needs a valid Verhoeff check digit", () => {
    const valid = (() => { for (let d = 0; d < 10; d++) if (verhoeff(`21234567890${d}`)) return `21234567890${d}`; throw new Error("none"); })();
    expect(verhoeff(valid)).toBe(true);
    const wrong = valid.slice(0, 11) + ((Number(valid[11]) + 1) % 10);
    expect(verhoeff(wrong)).toBe(false);
    expect(scanText(`aadhaar: ${valid}`).some((m) => m.detector === "aadhaar")).toBe(true);
    expect(scanText(`aadhaar: ${wrong}`).some((m) => m.detector === "aadhaar" && m.count > 1)).toBe(false);
  });

  test("Luhn rejects a card number with a bad check digit", () => {
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
  });

  test("GSTIN and IBAN checksums work", () => {
    expect(gstinValid("27AAPFU0939F1ZV")).toBe(true);
    expect(gstinValid("27AAPFU0939F1ZX")).toBe(false);
    expect(ibanValid("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(ibanValid("GB82 WEST 1234 5698 7654 33")).toBe(false);
  });

  test("generic account numbers need a matching column header", () => {
    expect(scanText("customer 123456789012 reference").some((m) => m.detector === "account_no")).toBe(false);
    expect(scanText("123456789012", { headerLine: "account_no" }).some((m) => m.detector === "account_no")).toBe(true);
  });

  test("a column header alone is evidence", () => {
    const matches = scanText("no values here", { headerLine: "employee_name,salary,health_condition" });
    const ids = matches.map((m) => m.detector);
    expect(ids).toContain("name");
    expect(ids).toContain("salary_term");
    expect(ids).toContain("health_term");
  });

  test("masking keeps only the last four characters", () => {
    expect(mask("411111111111111")).toBe("XXXXXXXXXXX1111");
    expect(mask("12")).toBe("XX");
    expect(mask("4111 1111 1111 1111")).not.toContain("4111 1111");
  });

  test("PAN requires a valid holder-type letter", () => {
    expect(scanText("PAN ABCPD1234K", { headerLine: "pan_no" }).some((m) => m.detector === "pan_in")).toBe(true);
    expect(scanText("code ABCXD1234K").some((m) => m.detector === "pan_in" && m.count > 0)).toBe(false);
  });
});

describe("data categories", () => {
  test("detector ids map onto ROPA categories", () => {
    expect(categoriesForDetectors(["aadhaar", "pan_in"])).toEqual(["government_id"]);
    expect(categoriesForDetectors(["card"])).toEqual(["payment_card"]);
  });

  test("sensitivity takes the worst category present", () => {
    expect(highestSensitivity(["contact"])).toBe("normal");
    expect(highestSensitivity(["contact", "government_id"])).toBe("sensitive");
    expect(highestSensitivity(["contact", "health"])).toBe("special");
  });
});

describe("template version", () => {
  test("is pinned so activities record what they answered against", () => {
    expect(ROPA_TEMPLATE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("localisation rules stay in their lane", () => {
  const flow = (cats: string[], licences: string[]) =>
    assessFlow({ origin_country: "IN", destination_country: "US", data_categories: cats, transfer_mechanism: "sccs", licences });

  test("RBI localisation covers payment transaction data, not every financial record", () => {
    expect(flow(["payment_transaction"], ["rbi_nbfc"]).results.some((r) => r.regime.includes("RBI"))).toBe(true);
    expect(flow(["financial", "identity"], ["rbi_nbfc"]).results.some((r) => r.regime.includes("RBI"))).toBe(false);
  });

  test("IRDAI record keeping covers insurance records, not ordinary customer contact data", () => {
    expect(flow(["insurance_policy"], ["irdai_ca"]).results.some((r) => r.regime.includes("IRDAI"))).toBe(true);
    expect(flow(["contact", "behavioural"], ["irdai_ca"]).results.some((r) => r.regime.includes("IRDAI"))).toBe(false);
  });

  test("CERT-In log retention covers logs, not behavioural analytics generally", () => {
    expect(flow(["system_logs"], []).results.some((r) => r.regime.includes("CERT-In"))).toBe(true);
    expect(flow(["behavioural"], []).results.some((r) => r.regime.includes("CERT-In"))).toBe(false);
  });
});

describe("bulk import parsing", () => {
  test("people: header row, any column order, comma or tab", () => {
    const { people } = parsePeople(`Department,Email Address,Full Name,Designation
Operations,priya@example.com,Priya Menon,Branch Operations Head
Human Resources,rahul@example.com,Rahul Nair,HR Manager`);
    expect(people).toHaveLength(2);
    expect(people[0]).toEqual({ name: "Priya Menon", email: "priya@example.com", department: "Operations", job_title: "Branch Operations Head" });
  });

  test("people: no header, and a name derived from the address when missing", () => {
    const { people } = parsePeople("anita.varghese@example.com\nRahul Nair\trahul@example.com\tHR");
    expect(people.map((p) => p.email)).toEqual(["anita.varghese@example.com", "rahul@example.com"]);
    expect(people[0].name).toBe("anita varghese");
  });

  test("people: lines without a usable email are reported, not silently dropped", () => {
    const { people, skipped } = parsePeople("Priya Menon, not-an-email\nrahul@example.com");
    expect(people).toHaveLength(1);
    expect(skipped).toHaveLength(1);
  });

  test("people: duplicate addresses collapse", () => {
    const { people } = parsePeople("a@example.com\nA@Example.com");
    expect(people).toHaveLength(1);
  });

  test("assets: unknown kinds fall back to application rather than failing", () => {
    const { assets } = parseAssets("Core lending platform, application, on-prem, IN, System of record\nWeird thing, spaceship, , ,");
    expect(assets[0].kind).toBe("application");
    expect(assets[0].country).toBe("IN");
    expect(assets[1].kind).toBe("application");
  });

  test("assets: a header row is skipped", () => {
    const { assets } = parseAssets("name,kind,provider\nHR share,file_share,NetApp");
    expect(assets).toHaveLength(1);
    expect(assets[0].name).toBe("HR share");
  });

  test("suggested assets come from answers already given", () => {
    const names = suggestAssets(answers({
      a4_infrastructure: ["aws", "on_prem"],
      a4_infra_regions: ["india"],
      iso_physical: "datacentre",
      a2_licences: ["rbi_nbfc"],
      a3_data_types: ["financial"],
    })).map((s) => s.name);
    expect(names).toContain("Primary data centre");
    expect(names.some((n) => n.startsWith("AWS account"))).toBe(true);
    expect(names).toContain("Core regulated business system");
  });

  test("task assignees that look like addresses become people", () => {
    const people = peopleFromTasks([{ assignee: "cfo@example.com" }, { assignee: "ask the CFO" }, { assignee: null }]);
    expect(people).toEqual([{ name: "cfo", email: "cfo@example.com" }]);
  });
});

describe("column header matching is word-aware", () => {
  test("'principal' is not an IP address column, 'client_ip' is", () => {
    expect(detectorsForHeader("principal")).not.toContain("ip");
    expect(detectorsForHeader("client_ip")).toContain("ip");
    expect(detectorsForHeader("ip")).toContain("ip");
    expect(detectorsForHeader("ip_address")).toContain("ip");
  });

  test("'latency' is not geolocation, 'latitude' is", () => {
    expect(detectorsForHeader("latency_ms")).not.toContain("geo");
    expect(detectorsForHeader("latitude")).toContain("geo");
  });
});

describe("accepting a proposed activity", () => {
  const questions = template();

  test("valid option values become answers, invented ones are dropped", () => {
    const answers = suggestionToAnswers({
      name: "Payroll administration",
      department: "human_resources",
      record_type: "controller",
      purpose: "To pay salaries",
      purpose_category: ["payroll", "invented_category"],
      data_categories: ["identity", "financial", "not_a_category"],
      frequency: "monthly",
      cross_border: "no",
      retention_period: "8 years after employment ends",
      retention_trigger: "from_contract_end",
    }, questions);
    const byId = Object.fromEntries(answers.map((a) => [a.question_id, a.value]));
    expect(byId.ropa_name).toBe("Payroll administration");
    expect(byId.ropa_purpose_category).toEqual(["payroll"]);
    expect(byId.ropa_data_categories).toEqual(["identity", "financial"]);
    expect(byId.ropa_frequency).toBe("monthly");
  });

  test("a field with no valid value is left unanswered rather than guessed", () => {
    const answers = suggestionToAnswers({ name: "X", department: "not_a_department", retention_period: "" }, questions);
    const ids = answers.map((a) => a.question_id);
    expect(ids).toContain("ropa_name");
    expect(ids).not.toContain("ropa_department");
    expect(ids).not.toContain("ropa_retention_period");
  });

  test("an exclusive option is not combined with others", () => {
    const answers = suggestionToAnswers({ lawful_basis: ["not_applicable", "consent"] }, questions);
    expect(answers.find((a) => a.question_id === "ropa_lawful_basis")!.value).toEqual(["not_applicable"]);
  });

  test("allowed values are taken from the live questionnaire, so customisation flows through", () => {
    const allowed = allowedValuesFor(questions);
    expect(allowed.department).toContain("human_resources");
    expect(allowed.data_categories).toContain("payment_transaction");
    expect(allowed.record_type).toEqual(["controller", "processor", "joint_controller", "unknown"]);
  });
});
