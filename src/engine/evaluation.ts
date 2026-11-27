/**
 * What still stands between an activity and approval. Each blocker is a sentence a privacy
 * manager can act on; warnings are worth reading but do not stop approval.
 */

export interface ApprovalInput {
  record_type: string;
  complete: boolean;
  missing: number;
  dpia_decision: string | null;
  flows: { name: string; tia_required: boolean; tia_has_conclusion: boolean }[];
  risks: { status: string; score: number }[];
  findings: { status: string }[];
}

export function approvalBlockers(a: ApprovalInput): { blockers: string[]; warnings: string[] } {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (a.record_type === "unknown") blockers.push("Confirm whether this is a controller, processor or joint-controller record.");
  if (!a.complete) blockers.push(`${a.missing} required question${a.missing === 1 ? " is" : "s are"} unanswered.`);
  if (!a.dpia_decision) blockers.push("Record the DPIA decision (step 1).");

  const missingTia = a.flows.filter((f) => f.tia_required && !f.tia_has_conclusion);
  if (missingTia.length) {
    blockers.push(`${missingTia.length} transfer${missingTia.length === 1 ? " needs" : "s need"} a transfer impact assessment with a written conclusion: ${missingTia.map((f) => f.name).join(", ")}.`);
  }

  const unreviewed = a.risks.filter((r) => r.status === "proposed").length;
  if (unreviewed) blockers.push(`${unreviewed} suggested risk${unreviewed === 1 ? " has" : "s have"} not been accepted or rejected (step 3).`);

  const openFindings = a.findings.filter((f) => f.status !== "closed").length;
  if (openFindings) blockers.push(`${openFindings} auditor finding${openFindings === 1 ? " is" : "s are"} still open.`);

  if (!a.flows.length) warnings.push("No data flows are mapped for this activity.");
  const highOpen = a.risks.filter((r) => r.status === "accepted" && r.score >= 15).length;
  if (highOpen) warnings.push(`${highOpen} accepted risk${highOpen === 1 ? " is" : "s are"} rated high. Make sure the treatment is adequate before approving.`);
  if (!a.risks.some((r) => r.status === "accepted" || r.status === "closed")) warnings.push("No risks have been recorded.");

  return { blockers, warnings };
}
