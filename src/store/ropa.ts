import { auditOrg, db, now } from "../db.ts";
import type { ActivityStatus, AnswerMap, AnswerValue, AssignmentRole, Option, Provenance, Question, RecordType } from "../types.ts";
import type { CustomQuestion, QuestionOverride } from "../engine/ropa.ts";

const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (s === null || s === undefined) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

const orgOf = (table: string, id: number) =>
  ((db.query(`SELECT organisation_id AS org FROM ${table} WHERE id = ?`).get(id) as { org: number } | null)?.org ?? 0);
const orgOfActivity = (id: number) => orgOf("processing_activities", id);
const orgOfAsset = (id: number) => orgOf("assets", id);
const orgOfFlow = (id: number) => orgOf("data_flows", id);
const orgOfAssignment = (id: number) => {
  const r = db.query("SELECT act.organisation_id AS org FROM assignments a JOIN processing_activities act ON act.id = a.activity_id WHERE a.id = ?").get(id) as { org: number } | null;
  return r?.org ?? 0;
};

// ---------- organisations ----------
export interface Organisation {
  id: number;
  name: string;
  legal_entity_name: string | null;
  country: string | null;
  created_at: string;
}

export function createOrganisation(name: string, actor: string, fields: { legal_entity_name?: string; country?: string } = {}) {
  const row = db.query("INSERT INTO organisations (name, legal_entity_name, country, created_by, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id")
    .get(name, fields.legal_entity_name ?? null, fields.country ?? null, actor, now()) as { id: number };
  return getOrganisation(row.id)!;
}

export const getOrganisation = (id: number) =>
  (db.query("SELECT * FROM organisations WHERE id = ?").get(id) as Organisation | null);

export function listOrganisations() {
  return db.query(`
    SELECT o.*,
      (SELECT COUNT(*) FROM assessments WHERE organisation_id = o.id) AS assessments,
      (SELECT COUNT(*) FROM processing_activities WHERE organisation_id = o.id) AS activities,
      (SELECT COUNT(*) FROM assets WHERE organisation_id = o.id) AS assets
    FROM organisations o ORDER BY o.id DESC`).all();
}

export function updateOrganisation(id: number, fields: { name?: string; legal_entity_name?: string; country?: string }) {
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    db.query(`UPDATE organisations SET ${k} = ? WHERE id = ?`).run(v, id);
  }
}

export const assessmentsForOrg = (orgId: number) =>
  db.query("SELECT id, name, created_at FROM assessments WHERE organisation_id = ? ORDER BY id DESC").all(orgId) as
    { id: number; name: string; created_at: string }[];

export const orgOfAssessment = (assessmentId: number) =>
  (db.query("SELECT organisation_id AS id FROM assessments WHERE id = ?").get(assessmentId) as { id: number | null } | null)?.id ?? null;

// ---------- people ----------
export interface Person {
  id: number;
  organisation_id: number;
  name: string;
  email: string;
  department: string | null;
  job_title: string | null;
}

export function upsertPerson(orgId: number, p: { name: string; email: string; department?: string; job_title?: string }, actor: string) {
  const row = db.query(`
    INSERT INTO people (organisation_id, name, email, department, job_title, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (organisation_id, email) DO UPDATE SET
      name = excluded.name, department = COALESCE(excluded.department, people.department), job_title = COALESCE(excluded.job_title, people.job_title)
    RETURNING id`).get(orgId, p.name, p.email.toLowerCase(), p.department ?? null, p.job_title ?? null, now()) as { id: number };
  auditOrg(orgId, actor, "person.upsert", { email: p.email });
  return row.id;
}

export const listPeople = (orgId: number) =>
  db.query("SELECT * FROM people WHERE organisation_id = ? ORDER BY department, name").all(orgId) as Person[];

export const getPerson = (id: number) => db.query("SELECT * FROM people WHERE id = ?").get(id) as Person | null;

// ---------- assets ----------
export interface Asset {
  id: number;
  organisation_id: number;
  name: string;
  kind: string;
  vendor: string | null;
  hosting: string | null;
  provider: string | null;
  region: string | null;
  country: string | null;
  is_third_party: number;
  owner_person_id: number | null;
  description: string | null;
  source: string;
  scan_id: number | null;
  updated_at: string;
}

export function createAsset(orgId: number, a: Partial<Asset> & { name: string; kind: string }, actor: string) {
  const row = db.query(`
    INSERT INTO assets (organisation_id, name, kind, vendor, hosting, provider, region, country, is_third_party,
      owner_person_id, description, source, scan_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(orgId, a.name, a.kind, a.vendor ?? null, a.hosting ?? null, a.provider ?? null, a.region ?? null,
      a.country ?? null, a.is_third_party ?? 0, a.owner_person_id ?? null, a.description ?? null,
      a.source ?? "manual", a.scan_id ?? null, actor, now(), now()) as { id: number };
  auditOrg(orgId, actor, "asset.create", { asset_id: row.id, name: a.name, source: a.source ?? "manual" });
  return row.id;
}

export function updateAsset(id: number, fields: Partial<Asset>, actor: string) {
  const allowed = ["name", "kind", "vendor", "hosting", "provider", "region", "country", "is_third_party", "owner_person_id", "description"];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || !allowed.includes(k)) continue;
    db.query(`UPDATE assets SET ${k} = ?, updated_at = ? WHERE id = ?`).run(v as never, now(), id);
  }
  auditOrg(orgOfAsset(id), actor, "asset.update", { asset_id: id, fields: Object.keys(fields) });
}

export const listAssets = (orgId: number) =>
  db.query("SELECT * FROM assets WHERE organisation_id = ? ORDER BY kind, name").all(orgId) as Asset[];

export const deleteAsset = (id: number, actor: string) => {
  const org = orgOfAsset(id);
  db.query("DELETE FROM assets WHERE id = ?").run(id);
  auditOrg(org, actor, "asset.delete", { asset_id: id });
};

// ---------- third parties ----------
export interface ThirdParty {
  id: number;
  organisation_id: number;
  name: string;
  role: string;
  country: string | null;
  dpa_in_place: number;
  dpa_reference: string | null;
  notes: string | null;
}

export function createThirdParty(orgId: number, t: Omit<ThirdParty, "id" | "organisation_id">, actor: string) {
  const row = db.query(`INSERT INTO third_parties (organisation_id, name, role, country, dpa_in_place, dpa_reference, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(orgId, t.name, t.role, t.country ?? null, t.dpa_in_place ?? 0, t.dpa_reference ?? null, t.notes ?? null, now()) as { id: number };
  auditOrg(orgId, actor, "third_party.create", { name: t.name });
  return row.id;
}

export const listThirdParties = (orgId: number) =>
  db.query("SELECT * FROM third_parties WHERE organisation_id = ? ORDER BY name").all(orgId) as ThirdParty[];

// ---------- questionnaire customisation ----------
export const getOverrides = (orgId: number): QuestionOverride[] =>
  (db.query("SELECT question_id, hidden, text_override, extra_options FROM ropa_question_overrides WHERE organisation_id = ?")
    .all(orgId) as { question_id: string; hidden: number; text_override: string | null; extra_options: string | null }[])
    .map((r) => ({ ...r, hidden: !!r.hidden, extra_options: parse<Option[] | null>(r.extra_options, null) }));

export function setOverride(orgId: number, questionId: string, o: { hidden?: boolean; text_override?: string | null; extra_options?: Option[] | null }, actor: string) {
  db.query(`INSERT INTO ropa_question_overrides (organisation_id, question_id, hidden, text_override, extra_options, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (organisation_id, question_id) DO UPDATE SET
      hidden = excluded.hidden, text_override = excluded.text_override, extra_options = excluded.extra_options, updated_at = excluded.updated_at`)
    .run(orgId, questionId, o.hidden ? 1 : 0, o.text_override ?? null, o.extra_options ? json(o.extra_options) : null, now());
  auditOrg(orgId, actor, "ropa.question_override", { question_id: questionId, ...o });
}

export const getCustomQuestions = (orgId: number): CustomQuestion[] =>
  (db.query("SELECT question_id, section, text, help, type, options, maps_to, sort_order FROM ropa_custom_questions WHERE organisation_id = ? ORDER BY sort_order")
    .all(orgId) as (CustomQuestion & { options: string | null })[])
    .map((r) => ({ ...r, options: parse<Option[] | null>(r.options, null), type: r.type as Question["type"] }));

export function addCustomQuestion(orgId: number, c: Omit<CustomQuestion, "sort_order"> & { sort_order?: number }, actor: string) {
  db.query(`INSERT INTO ropa_custom_questions (organisation_id, question_id, section, text, help, type, options, maps_to, sort_order, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(orgId, c.question_id, c.section, c.text, c.help ?? null, c.type, c.options ? json(c.options) : null, c.maps_to ?? null, c.sort_order ?? 0, now());
  auditOrg(orgId, actor, "ropa.custom_question", { question_id: c.question_id });
}

export const deleteCustomQuestion = (orgId: number, questionId: string) =>
  db.query("DELETE FROM ropa_custom_questions WHERE organisation_id = ? AND question_id = ?").run(orgId, questionId);

// ---------- processing activities ----------
export interface ActivityRow {
  id: number;
  organisation_id: number;
  ref: string;
  name: string;
  department: string | null;
  record_type: RecordType;
  status: ActivityStatus;
  version: number;
  answers: AnswerMap;
  questionnaire_version: string | null;
  review_due: string | null;
  department_id: number | null;
  signing_authority_person_id: number | null;
  dpia_decision: string | null;
  dpia_decision_note: string | null;
  dpia_triggers: string | null;
  dpia_decided_by: string | null;
  dpia_decided_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  approval_comment: string | null;
  created_at: string;
  updated_at: string;
}

const hydrate = (r: Record<string, unknown>): ActivityRow => ({
  ...(r as unknown as ActivityRow),
  answers: parse<AnswerMap>(r.answers as string, {}),
});

export function createActivity(orgId: number, a: { ref: string; name: string; record_type: RecordType; department?: string | null; questionnaire_version: string }, actor: string) {
  const row = db.query(`INSERT INTO processing_activities (organisation_id, ref, name, department, record_type, questionnaire_version, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(orgId, a.ref, a.name, a.department ?? null, a.record_type, a.questionnaire_version, actor, now(), now()) as { id: number };
  auditOrg(orgId, actor, "ropa.activity_create", { activity_id: row.id, ref: a.ref });
  return row.id;
}

export const getActivity = (id: number) => {
  const r = db.query("SELECT * FROM processing_activities WHERE id = ?").get(id) as Record<string, unknown> | null;
  return r ? hydrate(r) : null;
};

export const listActivities = (orgId: number) =>
  (db.query("SELECT * FROM processing_activities WHERE organisation_id = ? ORDER BY department, ref").all(orgId) as Record<string, unknown>[]).map(hydrate);

export function saveActivityAnswer(activityId: number, questionId: string, value: AnswerValue, unknown: boolean, provenance: Provenance, actor: string) {
  const activity = getActivity(activityId);
  if (!activity) return;
  const answers = { ...activity.answers };
  answers[questionId] = { question_id: questionId, value, unknown, provenance, note: null, updated_at: now() };
  db.query("UPDATE processing_activities SET answers = ?, updated_at = ? WHERE id = ?").run(json(answers), now(), activityId);
  auditOrg(activity.organisation_id, actor, "ropa.answer", { activity_id: activityId, question_id: questionId, unknown });
  syncFromAnswer(activity, questionId, value, actor);
}

/**
 * Two answers are also columns on the activity. Saving the answer — from any path: console,
 * process owner's link, AI draft — updates the column, so the two can never disagree.
 */
function syncFromAnswer(activity: ActivityRow, questionId: string, value: AnswerValue, actor: string) {
  if (questionId === "ropa_record_type" && typeof value === "string"
    && ["controller", "processor", "joint_controller", "unknown"].includes(value) && value !== activity.record_type) {
    db.query("UPDATE processing_activities SET record_type = ? WHERE id = ?").run(value, activity.id);
  }
  if (questionId === "ropa_department" && typeof value === "string" && /^dept:\d+$/.test(value)) {
    const deptId = Number(value.slice(5));
    const d = db.query("SELECT organisation_id, parent_id, hod_person_id FROM departments WHERE id = ?").get(deptId) as
      { organisation_id: number; parent_id: number | null; hod_person_id: number | null } | null;
    // Only a sub-department of the same organisation; anything else is ignored rather than trusted.
    if (d && d.organisation_id === activity.organisation_id && d.parent_id !== null && deptId !== activity.department_id) {
      setActivityDepartment(activity.id, deptId, actor);
      if (!activity.signing_authority_person_id && d.hod_person_id) {
        db.query("UPDATE processing_activities SET signing_authority_person_id = ? WHERE id = ?").run(d.hod_person_id, activity.id);
      }
    }
  }
}

const ACTIVITY_COLUMNS = new Set([
  "name", "department", "record_type", "status", "review_due", "signing_authority_person_id",
  "dpia_decision", "dpia_decision_note", "dpia_triggers", "dpia_decided_by", "dpia_decided_at",
  "approved_by", "approved_at", "approval_comment",
]);

export function setActivityFields(
  activityId: number,
  fields: {
    name?: string; department?: string | null; record_type?: RecordType; status?: ActivityStatus; review_due?: string | null;
    signing_authority_person_id?: number | null;
    dpia_decision?: string | null; dpia_decision_note?: string | null; dpia_triggers?: string | null;
    dpia_decided_by?: string | null; dpia_decided_at?: string | null;
    approved_by?: string | null; approved_at?: string | null; approval_comment?: string | null;
  },
  actor: string,
) {
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || !ACTIVITY_COLUMNS.has(k)) continue;
    db.query(`UPDATE processing_activities SET ${k} = ?, updated_at = ? WHERE id = ?`).run(v as never, now(), activityId);
  }
  auditOrg(orgOfActivity(activityId), actor, "ropa.activity_update", { activity_id: activityId, ...fields });
}

/** Places an activity in a sub-department, keeping the legacy text column in step with it. */
export function setActivityDepartment(activityId: number, departmentId: number | null, actor: string) {
  const name = departmentId === null ? null
    : (db.query("SELECT name FROM departments WHERE id = ?").get(departmentId) as { name: string } | null)?.name ?? null;
  db.query("UPDATE processing_activities SET department_id = ?, department = COALESCE(?, department), updated_at = ? WHERE id = ?")
    .run(departmentId, name, now(), activityId);
  auditOrg(orgOfActivity(activityId), actor, "ropa.activity_department", { activity_id: activityId, department_id: departmentId });
}

export function snapshotActivity(activityId: number, note: string, actor: string) {
  const a = getActivity(activityId)!;
  const version = a.version + 1;
  const snapshot = json({ ref: a.ref, name: a.name, record_type: a.record_type, department: a.department, answers: a.answers });
  const hash = new Bun.CryptoHasher("sha256").update(snapshot).digest("hex");
  db.transaction(() => {
    db.query("INSERT INTO activity_versions (activity_id, version, snapshot, hash, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(activityId, version, snapshot, hash, note, actor, now());
    db.query("UPDATE processing_activities SET version = ? WHERE id = ?").run(version, activityId);
  })();
  return { version, hash };
}

export const listVersions = (activityId: number) =>
  db.query("SELECT id, version, hash, note, created_by, created_at FROM activity_versions WHERE activity_id = ? ORDER BY version DESC").all(activityId) as
    { id: number; version: number; hash: string; note: string | null; created_by: string; created_at: string }[];

export const getVersion = (activityId: number, version: number) => {
  const r = db.query("SELECT * FROM activity_versions WHERE activity_id = ? AND version = ?").get(activityId, version) as
    { snapshot: string; hash: string; created_at: string; created_by: string } | null;
  return r ? { ...r, snapshot: parse<Record<string, unknown>>(r.snapshot, {}) } : null;
};

/** Hash of the activity as it stands now, used to tell whether a signature still covers it. */
export function currentHash(activityId: number) {
  const a = getActivity(activityId)!;
  return new Bun.CryptoHasher("sha256")
    .update(json({ ref: a.ref, name: a.name, record_type: a.record_type, department: a.department, answers: a.answers }))
    .digest("hex");
}

// ---------- links between activities, assets and third parties ----------
export const linkAsset = (activityId: number, assetId: number) =>
  db.query("INSERT OR IGNORE INTO activity_assets (activity_id, asset_id) VALUES (?, ?)").run(activityId, assetId);
export const unlinkAsset = (activityId: number, assetId: number) =>
  db.query("DELETE FROM activity_assets WHERE activity_id = ? AND asset_id = ?").run(activityId, assetId);
export const assetsForActivity = (activityId: number) =>
  db.query("SELECT a.* FROM assets a JOIN activity_assets x ON x.asset_id = a.id WHERE x.activity_id = ?").all(activityId) as Asset[];

export const linkThirdParty = (activityId: number, thirdPartyId: number) =>
  db.query("INSERT OR IGNORE INTO activity_third_parties (activity_id, third_party_id) VALUES (?, ?)").run(activityId, thirdPartyId);
export const thirdPartiesForActivity = (activityId: number) =>
  db.query("SELECT t.* FROM third_parties t JOIN activity_third_parties x ON x.third_party_id = t.id WHERE x.activity_id = ?").all(activityId) as ThirdParty[];

// ---------- assignments and tokens ----------
export interface AssignmentRow {
  id: number;
  activity_id: number;
  person_id: number;
  role: AssignmentRole;
  due_date: string | null;
  status: string;
  token_expires_at: string;
  revoked_at: string | null;
  last_opened_at: string | null;
  created_at: string;
}

export const hashToken = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/** The raw token is returned once, here, and never stored or logged. */
export function createAssignment(
  activityId: number, personId: number, role: AssignmentRole,
  opts: { due_date?: string | null; expires_in_days?: number }, actor: string,
) {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const expires = new Date(Date.now() + (opts.expires_in_days ?? 30) * 86_400_000).toISOString();
  const row = db.query(`INSERT INTO assignments (activity_id, person_id, role, due_date, token_hash, token_expires_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(activityId, personId, role, opts.due_date ?? null, hashToken(token), expires, actor, now()) as { id: number };
  auditOrg(orgOfActivity(activityId), actor, "ropa.assign", { activity_id: activityId, person_id: personId, role, due_date: opts.due_date ?? null });
  return { id: row.id, token, expires_at: expires };
}

export const listAssignments = (activityId: number) =>
  db.query(`SELECT a.id, a.activity_id, a.person_id, a.role, a.due_date, a.status, a.token_expires_at, a.revoked_at,
      a.last_opened_at, a.created_at, p.name AS person_name, p.email AS person_email, p.department
    FROM assignments a JOIN people p ON p.id = a.person_id WHERE a.activity_id = ? ORDER BY a.id`).all(activityId) as
    (AssignmentRow & { person_name: string; person_email: string; department: string | null })[];

export const openAssignments = (orgId: number) =>
  db.query(`SELECT a.id, a.role, a.due_date, a.status, a.revoked_at, a.token_expires_at,
      p.name AS person_name, p.email AS person_email, act.id AS activity_id, act.ref, act.name AS activity_name, act.status AS activity_status
    FROM assignments a
    JOIN people p ON p.id = a.person_id
    JOIN processing_activities act ON act.id = a.activity_id
    WHERE act.organisation_id = ? AND a.revoked_at IS NULL ORDER BY a.due_date IS NULL, a.due_date`).all(orgId);

export function resolveToken(token: string) {
  const row = db.query(`SELECT a.*, p.name AS person_name, p.email AS person_email, act.organisation_id
    FROM assignments a JOIN people p ON p.id = a.person_id JOIN processing_activities act ON act.id = a.activity_id
    WHERE a.token_hash = ?`).get(hashToken(token)) as
    (AssignmentRow & { person_name: string; person_email: string; organisation_id: number }) | null;
  if (!row) return { ok: false as const, error: "This link is not valid." };
  if (row.revoked_at) return { ok: false as const, error: "This link has been revoked." };
  if (row.token_expires_at < now()) return { ok: false as const, error: "This link has expired. Ask for a new one." };
  return { ok: true as const, assignment: row };
}

export function touchAssignment(id: number) {
  db.query("UPDATE assignments SET last_opened_at = ? WHERE id = ?").run(now(), id);
}

export function setAssignmentStatus(id: number, status: string) {
  db.query("UPDATE assignments SET status = ? WHERE id = ?").run(status, id);
}

export function revokeAssignment(id: number, actor: string) {
  db.query("UPDATE assignments SET revoked_at = ? WHERE id = ?").run(now(), id);
  auditOrg(orgOfAssignment(id), actor, "ropa.assignment_revoke", { assignment_id: id });
}

// ---------- sign-off ----------
export function addSignoff(
  activityId: number,
  s: { assignment_id: number | null; person_name: string; person_email: string; statement: string; version_hash: string; via: string },
) {
  db.query(`INSERT INTO signoffs (activity_id, assignment_id, person_name, person_email, statement, version_hash, via, signed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(activityId, s.assignment_id, s.person_name, s.person_email, s.statement, s.version_hash, s.via, now());
  auditOrg(orgOfActivity(activityId), s.person_email, "ropa.signoff", { activity_id: activityId, version_hash: s.version_hash, via: s.via });
}

export const listSignoffs = (activityId: number) =>
  db.query("SELECT * FROM signoffs WHERE activity_id = ? ORDER BY id DESC").all(activityId) as
    { id: number; person_name: string; person_email: string; statement: string; version_hash: string; via: string; signed_at: string }[];

// ---------- data flows ----------
export interface FlowRow {
  id: number;
  organisation_id: number;
  activity_id: number | null;
  name: string;
  source_asset_id: number | null;
  destination_asset_id: number | null;
  destination_third_party_id: number | null;
  data_categories: string[];
  transfer_mechanism: string | null;
  frequency: string | null;
  volume_band: string | null;
  encryption_in_transit: number;
  origin_country: string;
  destination_country: string;
  notes: string | null;
}

export function createFlow(orgId: number, f: Omit<FlowRow, "id" | "organisation_id">, actor: string) {
  const row = db.query(`INSERT INTO data_flows (organisation_id, activity_id, name, source_asset_id, destination_asset_id,
      destination_third_party_id, data_categories, transfer_mechanism, frequency, volume_band, encryption_in_transit,
      origin_country, destination_country, notes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(orgId, f.activity_id ?? null, f.name, f.source_asset_id ?? null, f.destination_asset_id ?? null,
      f.destination_third_party_id ?? null, json(f.data_categories ?? []), f.transfer_mechanism ?? null,
      f.frequency ?? null, f.volume_band ?? null, f.encryption_in_transit ?? 1, f.origin_country,
      f.destination_country, f.notes ?? null, actor, now(), now()) as { id: number };
  auditOrg(orgId, actor, "flow.create", { flow_id: row.id, name: f.name });
  return row.id;
}

const hydrateFlow = (r: Record<string, unknown>): FlowRow => ({
  ...(r as unknown as FlowRow),
  data_categories: parse<string[]>(r.data_categories as string, []),
});

export const listFlows = (orgId: number) =>
  (db.query("SELECT * FROM data_flows WHERE organisation_id = ? ORDER BY id").all(orgId) as Record<string, unknown>[]).map(hydrateFlow);

export const getFlow = (id: number) => {
  const r = db.query("SELECT * FROM data_flows WHERE id = ?").get(id) as Record<string, unknown> | null;
  return r ? hydrateFlow(r) : null;
};

export const deleteFlow = (id: number, actor: string) => {
  const org = orgOfFlow(id);
  db.query("DELETE FROM data_flows WHERE id = ?").run(id);
  auditOrg(org, actor, "flow.delete", { flow_id: id });
};

// ---------- transfer impact assessments ----------
export interface TiaRow {
  id: number;
  organisation_id: number;
  flow_id: number;
  destination_country: string;
  status: string;
  law_review: string | null;
  government_access: string | null;
  safeguards: string[];
  supplementary_measures: string[];
  residual_risk: string | null;
  conclusion: string | null;
  assessor: string | null;
  approver: string | null;
  approval_date: string | null;
  review_date: string | null;
  llm_draft: unknown;
  updated_at: string;
}

export function upsertTia(orgId: number, flowId: number, destination: string, fields: Partial<TiaRow>, actor: string) {
  const existing = db.query("SELECT id FROM transfer_impact_assessments WHERE flow_id = ?").get(flowId) as { id: number } | null;
  const id = existing?.id ?? (db.query(`INSERT INTO transfer_impact_assessments (organisation_id, flow_id, destination_country, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?) RETURNING id`).get(orgId, flowId, destination, now(), now()) as { id: number }).id;
  const columns = ["status", "law_review", "government_access", "safeguards", "supplementary_measures", "residual_risk",
    "conclusion", "assessor", "approver", "approval_date", "review_date", "llm_draft"];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || !columns.includes(k)) continue;
    const value = Array.isArray(v) || (k === "llm_draft" && v !== null && typeof v === "object") ? json(v) : (v as string | null);
    db.query(`UPDATE transfer_impact_assessments SET ${k} = ?, updated_at = ? WHERE id = ?`).run(value as never, now(), id);
  }
  auditOrg(orgId, actor, "tia.update", { flow_id: flowId, fields: Object.keys(fields) });
  return id;
}

const hydrateTia = (r: Record<string, unknown>): TiaRow => ({
  ...(r as unknown as TiaRow),
  safeguards: parse<string[]>(r.safeguards as string, []),
  supplementary_measures: parse<string[]>(r.supplementary_measures as string, []),
  llm_draft: parse<unknown>(r.llm_draft as string, null),
});

export const getTia = (flowId: number) => {
  const r = db.query("SELECT * FROM transfer_impact_assessments WHERE flow_id = ?").get(flowId) as Record<string, unknown> | null;
  return r ? hydrateTia(r) : null;
};

export const listTias = (orgId: number) =>
  (db.query("SELECT * FROM transfer_impact_assessments WHERE organisation_id = ? ORDER BY id").all(orgId) as Record<string, unknown>[]).map(hydrateTia);
