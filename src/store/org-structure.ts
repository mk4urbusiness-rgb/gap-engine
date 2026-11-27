import { auditOrg, db, now } from "../db.ts";
import { hashToken } from "./ropa.ts";

export interface Department {
  id: number;
  organisation_id: number;
  parent_id: number | null;
  name: string;
  hod_person_id: number | null;
  hod_name: string | null;
  hod_email: string | null;
  activity_count: number;
}

export interface DepartmentNode extends Department {
  children: Department[];
}

const SELECT = `SELECT d.id, d.organisation_id, d.parent_id, d.name, d.hod_person_id,
    p.name AS hod_name, p.email AS hod_email,
    (SELECT COUNT(*) FROM processing_activities a WHERE a.department_id = d.id) AS activity_count
  FROM departments d LEFT JOIN people p ON p.id = d.hod_person_id`;

export const getDepartment = (id: number) =>
  db.query(`${SELECT} WHERE d.id = ?`).get(id) as Department | null;

/** Two levels: departments, each holding sub-departments. Activities and HODs live on sub-departments. */
export function departmentTree(orgId: number): DepartmentNode[] {
  const all = db.query(`${SELECT} WHERE d.organisation_id = ? ORDER BY d.name`).all(orgId) as Department[];
  return all.filter((d) => d.parent_id === null).map((top) => ({
    ...top,
    children: all.filter((d) => d.parent_id === top.id),
  }));
}

export function createDepartment(orgId: number, name: string, parentId: number | null, actor: string) {
  if (parentId !== null) {
    const parent = getDepartment(parentId);
    if (!parent || parent.organisation_id !== orgId) throw new Error("Parent department not found");
    if (parent.parent_id !== null) throw new Error("Sub-departments cannot have their own sub-departments");
  }
  const row = db.query("INSERT INTO departments (organisation_id, parent_id, name, created_at) VALUES (?, ?, ?, ?) RETURNING id")
    .get(orgId, parentId, name.trim(), now()) as { id: number };
  auditOrg(orgId, actor, "department.create", { department_id: row.id, name, parent_id: parentId });
  return row.id;
}

export function updateDepartment(id: number, fields: { name?: string; hod_person_id?: number | null }, actor: string) {
  const d = getDepartment(id)!;
  if (fields.name !== undefined) db.query("UPDATE departments SET name = ? WHERE id = ?").run(fields.name.trim(), id);
  if (fields.hod_person_id !== undefined) db.query("UPDATE departments SET hod_person_id = ? WHERE id = ?").run(fields.hod_person_id, id);
  auditOrg(d.organisation_id, actor, "department.update", { department_id: id, ...fields });
}

export function deleteDepartment(id: number, actor: string) {
  const d = getDepartment(id)!;
  const children = (db.query("SELECT COUNT(*) AS n FROM departments WHERE parent_id = ?").get(id) as { n: number }).n;
  if (children) throw new Error("Remove its sub-departments first");
  if (d.activity_count) throw new Error(`${d.activity_count} activities still belong to it — move them first`);
  db.query("DELETE FROM departments WHERE id = ?").run(id);
  auditOrg(d.organisation_id, actor, "department.delete", { department_id: id, name: d.name });
}

export const activitiesInDepartment = (departmentId: number) =>
  db.query(`SELECT a.id, a.ref, a.name, a.status, a.record_type, a.updated_at, a.signing_authority_person_id,
      (SELECT GROUP_CONCAT(p.name, ', ') FROM assignments s JOIN people p ON p.id = s.person_id
        WHERE s.activity_id = a.id AND s.revoked_at IS NULL AND s.role = 'process_owner') AS process_owners
    FROM processing_activities a WHERE a.department_id = ? ORDER BY a.ref`).all(departmentId) as
    { id: number; ref: string; name: string; status: string; record_type: string; updated_at: string; signing_authority_person_id: number | null; process_owners: string | null }[];

// ---------- department-scoped HOD links ----------

export function createHodLink(departmentId: number, personId: number, days: number, actor: string) {
  const d = getDepartment(departmentId)!;
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const expires = new Date(Date.now() + days * 86_400_000).toISOString();
  db.query(`INSERT INTO department_links (department_id, person_id, token_hash, token_expires_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(departmentId, personId, hashToken(token), expires, actor, now());
  auditOrg(d.organisation_id, actor, "department.hod_link", { department_id: departmentId, person_id: personId });
  return { token, expires_at: expires };
}

export const listHodLinks = (departmentId: number) =>
  db.query(`SELECT l.id, l.token_expires_at, l.revoked_at, l.last_opened_at, l.created_at, p.name AS person_name, p.email AS person_email
    FROM department_links l JOIN people p ON p.id = l.person_id WHERE l.department_id = ? ORDER BY l.id DESC`).all(departmentId);

export function revokeHodLink(linkId: number, departmentId: number, actor: string) {
  const d = getDepartment(departmentId)!;
  db.query("UPDATE department_links SET revoked_at = ? WHERE id = ? AND department_id = ?").run(now(), linkId, departmentId);
  auditOrg(d.organisation_id, actor, "department.hod_link_revoke", { link_id: linkId });
}

export function resolveHodLink(token: string) {
  const r = db.query(`SELECT l.*, p.name AS person_name, p.email AS person_email
    FROM department_links l JOIN people p ON p.id = l.person_id WHERE l.token_hash = ?`).get(hashToken(token)) as
    { id: number; department_id: number; person_id: number; token_expires_at: string; revoked_at: string | null; person_name: string; person_email: string } | null;
  if (!r) return { ok: false as const, error: "This link is not valid." };
  if (r.revoked_at) return { ok: false as const, error: "This link has been revoked." };
  if (r.token_expires_at < now()) return { ok: false as const, error: "This link has expired. Ask for a new one." };
  db.query("UPDATE department_links SET last_opened_at = ? WHERE id = ?").run(now(), r.id);
  return { ok: true as const, link: r };
}
