import { auditOrg, db, now } from "../db.ts";

/** Risks captured during evaluation, and findings raised by an auditor. Both belong to an activity. */

export interface Risk {
  id: number;
  organisation_id: number;
  activity_id: number;
  title: string;
  description: string | null;
  likelihood: number;
  impact: number;
  treatment: string;
  treatment_plan: string | null;
  owner: string | null;
  status: "proposed" | "accepted" | "rejected" | "closed";
  source: "manual" | "ai";
  created_by: string;
  created_at: string;
  updated_at: string;
}

/** Likelihood × impact on a 5×5 matrix. */
export const riskScore = (r: { likelihood: number; impact: number }) => r.likelihood * r.impact;
export const riskBand = (score: number) => (score >= 15 ? "high" : score >= 8 ? "medium" : "low");

export const listRisks = (activityId: number) =>
  db.query("SELECT * FROM risks WHERE activity_id = ? ORDER BY likelihood * impact DESC, id").all(activityId) as Risk[];

export const listOrgRisks = (orgId: number) =>
  db.query("SELECT * FROM risks WHERE organisation_id = ? ORDER BY likelihood * impact DESC").all(orgId) as Risk[];

export function addRisk(
  orgId: number, activityId: number,
  r: { title: string; description?: string | null; likelihood: number; impact: number; treatment?: string; treatment_plan?: string | null; owner?: string | null; status?: Risk["status"]; source?: Risk["source"] },
  actor: string,
) {
  const row = db.query(`INSERT INTO risks (organisation_id, activity_id, title, description, likelihood, impact, treatment,
      treatment_plan, owner, status, source, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(orgId, activityId, r.title, r.description ?? null, r.likelihood, r.impact, r.treatment ?? "mitigate",
      r.treatment_plan ?? null, r.owner ?? null, r.status ?? "proposed", r.source ?? "manual", actor, now(), now()) as { id: number };
  auditOrg(orgId, actor, "risk.add", { activity_id: activityId, risk_id: row.id, source: r.source ?? "manual" });
  return row.id;
}

const RISK_COLUMNS = new Set(["title", "description", "likelihood", "impact", "treatment", "treatment_plan", "owner", "status"]);

export function updateRisk(riskId: number, fields: Partial<Risk>, actor: string) {
  const r = db.query("SELECT organisation_id, activity_id FROM risks WHERE id = ?").get(riskId) as { organisation_id: number; activity_id: number };
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || !RISK_COLUMNS.has(k)) continue;
    db.query(`UPDATE risks SET ${k} = ?, updated_at = ? WHERE id = ?`).run(v as never, now(), riskId);
  }
  auditOrg(r.organisation_id, actor, "risk.update", { risk_id: riskId, fields: Object.keys(fields) });
}

export function deleteRisk(riskId: number, actor: string) {
  const r = db.query("SELECT organisation_id FROM risks WHERE id = ?").get(riskId) as { organisation_id: number };
  db.query("DELETE FROM risks WHERE id = ?").run(riskId);
  auditOrg(r.organisation_id, actor, "risk.delete", { risk_id: riskId });
}

export const getRisk = (id: number) => db.query("SELECT * FROM risks WHERE id = ?").get(id) as Risk | null;

// ---------- auditor findings ----------

export interface AuditFinding {
  id: number;
  organisation_id: number;
  activity_id: number;
  severity: "high" | "medium" | "low";
  text: string;
  status: "open" | "responded" | "closed";
  raised_by: string;
  response: string | null;
  responded_by: string | null;
  responded_at: string | null;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
}

export const listFindings = (activityId: number) =>
  db.query("SELECT * FROM audit_findings WHERE activity_id = ? ORDER BY status = 'closed', id DESC").all(activityId) as AuditFinding[];

export const listOrgFindings = (orgId: number) =>
  db.query(`SELECT f.*, a.ref, a.name AS activity_name FROM audit_findings f
    JOIN processing_activities a ON a.id = f.activity_id WHERE f.organisation_id = ? ORDER BY f.status = 'closed', f.id DESC`).all(orgId) as
    (AuditFinding & { ref: string; activity_name: string })[];

export const getFinding = (id: number) => db.query("SELECT * FROM audit_findings WHERE id = ?").get(id) as AuditFinding | null;

export function raiseFinding(orgId: number, activityId: number, f: { severity: string; text: string }, actor: string) {
  const row = db.query(`INSERT INTO audit_findings (organisation_id, activity_id, severity, text, raised_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING id`).get(orgId, activityId, f.severity, f.text, actor, now()) as { id: number };
  auditOrg(orgId, actor, "audit_finding.raise", { activity_id: activityId, finding_id: row.id, severity: f.severity });
  return row.id;
}

export function respondToFinding(findingId: number, response: string, actor: string) {
  const f = getFinding(findingId)!;
  db.query("UPDATE audit_findings SET response = ?, responded_by = ?, responded_at = ?, status = 'responded' WHERE id = ?")
    .run(response, actor, now(), findingId);
  auditOrg(f.organisation_id, actor, "audit_finding.respond", { finding_id: findingId });
}

export function setFindingStatus(findingId: number, status: "open" | "closed", actor: string) {
  const f = getFinding(findingId)!;
  db.query("UPDATE audit_findings SET status = ?, closed_by = ?, closed_at = ? WHERE id = ?")
    .run(status, status === "closed" ? actor : null, status === "closed" ? now() : null, findingId);
  auditOrg(f.organisation_id, actor, `audit_finding.${status === "closed" ? "close" : "reopen"}`, { finding_id: findingId });
}
