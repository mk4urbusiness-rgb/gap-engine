import { describe, expect, test } from "bun:test";
import { screenDpia, type DpiaContext } from "../src/engine/dpia.ts";
import { approvalBlockers, type ApprovalInput } from "../src/engine/evaluation.ts";
import { checkCompleteness, resolveQuestions } from "../src/engine/ropa.ts";
import { canTransition } from "../src/engine/workflow.ts";
import { addRisk, getRisk, riskBand, riskScore } from "../src/store/evaluation.ts";
import { createDepartment, updateDepartment } from "../src/store/org-structure.ts";
import { createActivity, createOrganisation, getActivity, saveActivityAnswer, upsertPerson } from "../src/store/ropa.ts";

const ctx = (fields: DpiaContext["fields"], over: Partial<DpiaContext> = {}): DpiaContext => ({
  fields, flows: [], gdprApplies: true, dpdp: { applies: false, sdf: "no" }, ...over,
});

describe("DPIA screening", () => {
  test("solely automated decisions require a DPIA on their own", () => {
    const r = screenDpia(ctx({ automated_decisions: "yes" }));
    expect(r.outcome).toBe("required");
    expect(r.triggers.find((t) => t.id === "automated_decisions")?.mandatory_alone).toBe(true);
  });

  test("special category data at large scale is an Art. 35(3)(b) case", () => {
    const r = screenDpia(ctx({ special_categories: ["health"], volume_band: "gt_1m" }));
    expect(r.outcome).toBe("required");
    expect(r.triggers.map((t) => t.id)).toContain("special_large_scale");
  });

  test("two ordinary criteria make it required where GDPR applies", () => {
    const r = screenDpia(ctx({ data_categories: ["financial"], volume_band: "100k_1m" }));
    expect(r.triggers.length).toBe(2);
    expect(r.outcome).toBe("required");
  });

  test("one criterion is borderline, none is not required", () => {
    expect(screenDpia(ctx({ data_categories: ["financial"] })).outcome).toBe("borderline");
    expect(screenDpia(ctx({ data_categories: ["contact"] })).outcome).toBe("not_required");
  });

  test("high-risk processing with no regime imposing a duty is only recommended", () => {
    const r = screenDpia(ctx({ automated_decisions: "yes" }, { gdprApplies: false, dpdp: { applies: true, sdf: "no" } }));
    expect(r.outcome).toBe("recommended");
  });

  test("DPDP imposes the duty only on a notified Significant Data Fiduciary", () => {
    const notified = screenDpia(ctx({ automated_decisions: "yes" }, { gdprApplies: false, dpdp: { applies: true, sdf: "notified" } }));
    expect(notified.outcome).toBe("required");
    expect(notified.regimes.find((x) => x.regime.startsWith("DPDP"))?.applies).toBe(true);
  });

  test("sensitive data crossing a border counts as a criterion", () => {
    const r = screenDpia(ctx({}, { flows: [{ cross_border: true, data_categories: ["health"] }] }));
    expect(r.triggers.map((t) => t.id)).toContain("sensitive_abroad");
  });
});

describe("approval blockers", () => {
  const ready: ApprovalInput = {
    record_type: "controller", complete: true, missing: 0, dpia_decision: "not_required",
    flows: [{ name: "App to CRM", tia_required: false, tia_has_conclusion: false }],
    risks: [{ status: "accepted", score: 6 }], findings: [{ status: "closed" }],
  };

  test("a finished evaluation has no blockers", () => {
    expect(approvalBlockers(ready).blockers).toEqual([]);
  });

  test("each missing step blocks approval", () => {
    const cases: Partial<ApprovalInput>[] = [
      { record_type: "unknown" },
      { complete: false, missing: 3 },
      { dpia_decision: null },
      { flows: [{ name: "To US", tia_required: true, tia_has_conclusion: false }] },
      { risks: [{ status: "proposed", score: 12 }] },
      { findings: [{ status: "responded" }] },
    ];
    for (const c of cases) expect(approvalBlockers({ ...ready, ...c }).blockers.length, JSON.stringify(c)).toBe(1);
  });

  test("a TIA with a conclusion clears the transfer blocker", () => {
    const r = approvalBlockers({ ...ready, flows: [{ name: "To US", tia_required: true, tia_has_conclusion: true }] });
    expect(r.blockers).toEqual([]);
  });

  test("high accepted risks warn but do not block", () => {
    const r = approvalBlockers({ ...ready, risks: [{ status: "accepted", score: 20 }] });
    expect(r.blockers).toEqual([]);
    expect(r.warnings.join(" ")).toContain("high");
  });
});

describe("workflow after submission", () => {
  test("submitted records go through flow mapping and evaluation before approval", () => {
    expect(canTransition("approve", "submitted", { complete: true }).ok).toBe(false);
    expect(canTransition("start_mapping", "submitted").to).toBe("flow_mapping");
    expect(canTransition("finish_mapping", "flow_mapping").to).toBe("evaluation");
    expect(canTransition("approve", "evaluation", { complete: true, recordType: "controller" }).to).toBe("approved");
  });

  test("an unconfirmed record type blocks approval and signing", () => {
    expect(canTransition("approve", "evaluation", { complete: true, recordType: "unknown" }).ok).toBe(false);
    expect(canTransition("sign", "approved", { role: "signing_authority", complete: true, recordType: "unknown" }).ok).toBe(false);
  });

  test("the privacy team can send a record back from any review stage", () => {
    for (const s of ["submitted", "flow_mapping", "evaluation", "approved"] as const) {
      expect(canTransition("request_changes", s).to).toBe("needs_update");
    }
  });

  test("an unknown record type is held to the controller standard", () => {
    const q = resolveQuestions([], []);
    const asUnknown = checkCompleteness(q, {}, "unknown").missing.length;
    expect(asUnknown).toBe(checkCompleteness(q, {}, "controller").missing.length);
    expect(asUnknown).toBeGreaterThanOrEqual(checkCompleteness(q, {}, "processor").missing.length);
  });
});

describe("risk scoring", () => {
  test("score is likelihood times impact, banded", () => {
    expect(riskScore({ likelihood: 3, impact: 5 })).toBe(15);
    expect(riskBand(15)).toBe("high");
    expect(riskBand(8)).toBe("medium");
    expect(riskBand(4)).toBe("low");
  });

  test("the database refuses a rating outside 1–5", () => {
    const org = createOrganisation("Risky", "test").id;
    const act = createActivity(org, { ref: "R-1", name: "R", record_type: "controller", questionnaire_version: "t" }, "test");
    expect(() => addRisk(org, act, { title: "Bad", likelihood: 6, impact: 1 }, "test")).toThrow();
    const ok = addRisk(org, act, { title: "Fine", likelihood: 2, impact: 4 }, "test");
    expect(getRisk(ok)?.status).toBe("proposed");
  });
});

describe("department answer keeps the activity in the tree", () => {
  test("answering the department question moves the activity and defaults the signing authority to the HOD", () => {
    const org = createOrganisation("Treeco", "test").id;
    const top = createDepartment(org, "Operations", null, "test");
    const sub = createDepartment(org, "Collections", top, "test");
    const hod = upsertPerson(org, { name: "Head of Collections", email: "hoc@example.com" }, "test");
    updateDepartment(sub, { hod_person_id: hod }, "test");
    const act = createActivity(org, { ref: "T-1", name: "Recovery calls", record_type: "unknown", questionnaire_version: "t" }, "test");

    saveActivityAnswer(act, "ropa_department", `dept:${sub}`, false, "manual", "test");
    const a = getActivity(act)!;
    expect(a.department_id).toBe(sub);
    expect(a.signing_authority_person_id).toBe(hod);

    saveActivityAnswer(act, "ropa_record_type", "processor", false, "manual", "test");
    expect(getActivity(act)!.record_type).toBe("processor");
  });

  test("a department from another organisation is ignored", () => {
    const mine = createOrganisation("Mine", "test").id;
    const theirs = createOrganisation("Theirs", "test").id;
    const top = createDepartment(theirs, "Theirs top", null, "test");
    const foreign = createDepartment(theirs, "Theirs sub", top, "test");
    const act = createActivity(mine, { ref: "M-1", name: "M", record_type: "controller", questionnaire_version: "t" }, "test");
    saveActivityAnswer(act, "ropa_department", `dept:${foreign}`, false, "manual", "test");
    expect(getActivity(act)!.department_id).toBeNull();
  });
});
