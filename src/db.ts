import { Database } from "bun:sqlite";
import { FRAMEWORKS } from "./catalog/frameworks.ts";
import type { Answer, AnswerMap, AnswerValue, ExclusionRecord, Provenance } from "./types.ts";
import type { CustomRequirement } from "./engine/modulation.ts";

const path = process.env.GAP_DB ?? "gap-engine.sqlite";
export const db = new Database(path, { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS assessments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  business_description TEXT,
  scope_statement TEXT,
  framework_versions TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS answers (
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  value TEXT,
  unknown INTEGER NOT NULL DEFAULT 0,
  provenance TEXT NOT NULL,
  note TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, question_id)
);
CREATE TABLE IF NOT EXISTS suggestions (
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  value TEXT NOT NULL,
  rationale TEXT,
  confidence TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, question_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  title TEXT NOT NULL,
  assignee TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS scope (
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  framework_id TEXT NOT NULL,
  in_scope INTEGER NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, framework_id)
);
CREATE TABLE IF NOT EXISTS overrides (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  framework_id TEXT NOT NULL,
  original TEXT NOT NULL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exclusions (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  framework_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  justification TEXT NOT NULL,
  approver TEXT NOT NULL,
  approval_date TEXT NOT NULL,
  review_date TEXT NOT NULL,
  llm_verdict TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE TABLE IF NOT EXISTS custom_requirements (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  framework_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  owner TEXT,
  evidence_expectation TEXT,
  test_procedure TEXT,
  origin TEXT,
  tailors_ref TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, framework_id, ref)
);
CREATE TABLE IF NOT EXISTS findings (
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  framework_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  current_practice TEXT,
  evidence TEXT,
  llm TEXT,
  llm_input_hash TEXT,
  implementation_status TEXT,
  design_score INTEGER,
  operating_score INTEGER,
  maturity TEXT,
  consultant_notes TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, framework_id, ref)
);
CREATE TABLE IF NOT EXISTS llm_reviews (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  output TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  at TEXT NOT NULL
);
`;

const MIGRATIONS: (() => void)[] = [
  // 0 — schema as it existed before the ROPA module; idempotent for databases created by it.
  () => db.exec(BASE_SCHEMA),

  // 1 — organisations own the register; every assessment belongs to one.
  () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS organisations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        legal_entity_name TEXT,
        country TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL
      );`);
    const cols = db.query("PRAGMA table_info(assessments)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "organisation_id")) {
      db.exec("ALTER TABLE assessments ADD COLUMN organisation_id INTEGER REFERENCES organisations(id)");
    }
    // Existing assessments predate organisations: give each one its own, named after the assessment.
    const orphans = db.query("SELECT id, name, created_at FROM assessments WHERE organisation_id IS NULL").all() as
      { id: number; name: string; created_at: string }[];
    for (const a of orphans) {
      const org = db.query("INSERT INTO organisations (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id")
        .get(a.name, "migration", a.created_at) as { id: number };
      db.query("UPDATE assessments SET organisation_id = ? WHERE id = ?").run(org.id, a.id);
    }
  },

  // 2 — ROPA register: people, assets, activities, assignments, sign-off, flows, transfer assessments.
  () => db.exec(`
    CREATE TABLE IF NOT EXISTS people (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      department TEXT,
      job_title TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (organisation_id, email)
    );
    CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      vendor TEXT,
      hosting TEXT,
      provider TEXT,
      region TEXT,
      country TEXT,
      is_third_party INTEGER NOT NULL DEFAULT 0,
      owner_person_id INTEGER REFERENCES people(id),
      description TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      scan_id INTEGER,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_org ON assets (organisation_id);
    CREATE TABLE IF NOT EXISTS third_parties (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      country TEXT,
      dpa_in_place INTEGER NOT NULL DEFAULT 0,
      dpa_reference TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS processing_activities (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      ref TEXT NOT NULL,
      name TEXT NOT NULL,
      department TEXT,
      record_type TEXT NOT NULL DEFAULT 'controller',
      status TEXT NOT NULL DEFAULT 'draft',
      version INTEGER NOT NULL DEFAULT 0,
      answers TEXT NOT NULL DEFAULT '{}',
      questionnaire_version TEXT,
      review_due TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (organisation_id, ref)
    );
    CREATE INDEX IF NOT EXISTS idx_activities_org ON processing_activities (organisation_id);
    CREATE TABLE IF NOT EXISTS activity_versions (
      id INTEGER PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      snapshot TEXT NOT NULL,
      hash TEXT NOT NULL,
      note TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_assets (
      activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
      asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      PRIMARY KEY (activity_id, asset_id)
    );
    CREATE TABLE IF NOT EXISTS activity_third_parties (
      activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
      third_party_id INTEGER NOT NULL REFERENCES third_parties(id) ON DELETE CASCADE,
      PRIMARY KEY (activity_id, third_party_id)
    );
    CREATE TABLE IF NOT EXISTS assignments (
      id INTEGER PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
      person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      token_hash TEXT NOT NULL,
      token_expires_at TEXT NOT NULL,
      revoked_at TEXT,
      last_opened_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assignments_token ON assignments (token_hash);
    CREATE TABLE IF NOT EXISTS signoffs (
      id INTEGER PRIMARY KEY,
      activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
      assignment_id INTEGER REFERENCES assignments(id),
      person_name TEXT NOT NULL,
      person_email TEXT NOT NULL,
      statement TEXT NOT NULL,
      version_hash TEXT NOT NULL,
      via TEXT NOT NULL,
      signed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ropa_question_overrides (
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0,
      text_override TEXT,
      extra_options TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (organisation_id, question_id)
    );
    CREATE TABLE IF NOT EXISTS ropa_custom_questions (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL,
      section TEXT NOT NULL,
      text TEXT NOT NULL,
      help TEXT,
      type TEXT NOT NULL,
      options TEXT,
      maps_to TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE (organisation_id, question_id)
    );
    CREATE TABLE IF NOT EXISTS data_flows (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      activity_id INTEGER REFERENCES processing_activities(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      source_asset_id INTEGER REFERENCES assets(id),
      destination_asset_id INTEGER REFERENCES assets(id),
      destination_third_party_id INTEGER REFERENCES third_parties(id),
      data_categories TEXT NOT NULL DEFAULT '[]',
      transfer_mechanism TEXT,
      frequency TEXT,
      volume_band TEXT,
      encryption_in_transit INTEGER NOT NULL DEFAULT 1,
      origin_country TEXT NOT NULL,
      destination_country TEXT NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_flows_org ON data_flows (organisation_id);
    CREATE TABLE IF NOT EXISTS transfer_impact_assessments (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      flow_id INTEGER NOT NULL REFERENCES data_flows(id) ON DELETE CASCADE,
      destination_country TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      law_review TEXT,
      government_access TEXT,
      safeguards TEXT NOT NULL DEFAULT '[]',
      supplementary_measures TEXT NOT NULL DEFAULT '[]',
      residual_risk TEXT,
      conclusion TEXT,
      assessor TEXT,
      approver TEXT,
      approval_date TEXT,
      review_date TEXT,
      llm_draft TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`),

  // 3 — discovery: imported scan reports, their findings, and the clusters reviewed before promotion.
  () => db.exec(`
    CREATE TABLE IF NOT EXISTS scans (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      host TEXT NOT NULL,
      scanner_version TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      targets TEXT NOT NULL DEFAULT '[]',
      finding_count INTEGER NOT NULL DEFAULT 0,
      baseline_report_hash TEXT,
      imported_by TEXT NOT NULL,
      imported_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS scan_findings (
      id INTEGER PRIMARY KEY,
      scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
      cluster_id INTEGER,
      location TEXT NOT NULL,
      file_name TEXT,
      format TEXT,
      source_kind TEXT NOT NULL,
      data_types TEXT NOT NULL DEFAULT '[]',
      match_counts TEXT NOT NULL DEFAULT '{}',
      confidence REAL,
      size_bytes INTEGER,
      last_modified TEXT,
      owner TEXT,
      readable_by TEXT,
      change_frequency TEXT,
      parsed INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending',
      asset_id INTEGER REFERENCES assets(id),
      notes TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_findings_scan ON scan_findings (scan_id);
    CREATE INDEX IF NOT EXISTS idx_findings_cluster ON scan_findings (cluster_id);
    CREATE TABLE IF NOT EXISTS scan_clusters (
      id INTEGER PRIMARY KEY,
      scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      store_kind TEXT,
      key_prefix TEXT,
      data_types TEXT NOT NULL DEFAULT '[]',
      finding_count INTEGER NOT NULL DEFAULT 0,
      total_matches INTEGER NOT NULL DEFAULT 0,
      confidence TEXT,
      false_positive_risk TEXT,
      suggested_activity TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      asset_id INTEGER REFERENCES assets(id),
      activity_id INTEGER REFERENCES processing_activities(id),
      created_at TEXT NOT NULL
    );`),

  // 4 — audit entries can belong to an organisation rather than an assessment, so the table is rebuilt
  //     with both keys nullable.
  () => db.exec(`
    CREATE TABLE IF NOT EXISTS audit_log_v2 (
      id INTEGER PRIMARY KEY,
      assessment_id INTEGER REFERENCES assessments(id) ON DELETE CASCADE,
      organisation_id INTEGER REFERENCES organisations(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      at TEXT NOT NULL
    );
    INSERT INTO audit_log_v2 (id, assessment_id, actor, action, detail, at)
      SELECT id, assessment_id, actor, action, detail, at FROM audit_log;
    DROP TABLE audit_log;
    ALTER TABLE audit_log_v2 RENAME TO audit_log;
    CREATE INDEX IF NOT EXISTS idx_audit_assessment ON audit_log (assessment_id);
    CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log (organisation_id);`),

  // 5 — model reviews can belong to an organisation (the ROPA register) as well as an assessment.
  () => db.exec(`
    CREATE TABLE IF NOT EXISTS llm_reviews_v2 (
      id INTEGER PRIMARY KEY,
      assessment_id INTEGER REFERENCES assessments(id) ON DELETE CASCADE,
      organisation_id INTEGER REFERENCES organisations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      output TEXT NOT NULL,
      model TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO llm_reviews_v2 (id, assessment_id, kind, input_hash, output, model, created_at)
      SELECT id, assessment_id, kind, input_hash, output, model, created_at FROM llm_reviews;
    DROP TABLE llm_reviews;
    ALTER TABLE llm_reviews_v2 RENAME TO llm_reviews;
    CREATE INDEX IF NOT EXISTS idx_reviews_org ON llm_reviews (organisation_id, kind);`),

  // 6 — per-call model usage, so cost per client is measurable rather than estimated.
  () => db.exec(`
    CREATE TABLE IF NOT EXISTS llm_usage (
      id INTEGER PRIMARY KEY,
      organisation_id INTEGER,
      assessment_id INTEGER,
      task TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_usage_org ON llm_usage (organisation_id);`),

  // 7 — accounts, sessions and per-organisation roles; the department tree; department-scoped HOD links.
  () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        is_firm INTEGER NOT NULL DEFAULT 0,
        is_admin INTEGER NOT NULL DEFAULT 0,
        must_change_password INTEGER NOT NULL DEFAULT 1,
        disabled_at TEXT,
        last_login_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
      CREATE TABLE IF NOT EXISTS memberships (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        granted_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, organisation_id)
      );
      CREATE TABLE IF NOT EXISTS departments (
        id INTEGER PRIMARY KEY,
        organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES departments(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        hod_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_name
        ON departments (organisation_id, COALESCE(parent_id, 0), name);
      CREATE TABLE IF NOT EXISTS department_links (
        id INTEGER PRIMARY KEY,
        department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
        person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        token_expires_at TEXT NOT NULL,
        revoked_at TEXT,
        last_opened_at TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`);

    const addColumn = (table: string, column: string, ddl: string) => {
      const cols = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addColumn("processing_activities", "department_id", "department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL");
    addColumn("people", "department_id", "department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL");

    // Free-text departments become tree nodes: one department per distinct string, with a "General"
    // sub-department underneath that the activity is attached to. Tidy-up happens in the UI.
    // The column was only set at creation and never synced from the questionnaire answer, so fall
    // back to the answer where the column is empty.
    const candidates = db.query(`SELECT id, organisation_id, department, answers FROM processing_activities
      WHERE department_id IS NULL`).all() as { id: number; organisation_id: number; department: string | null; answers: string }[];
    const rows = candidates.flatMap((r) => {
      let answered: unknown = null;
      try { answered = (JSON.parse(r.answers || "{}") as Record<string, { value?: unknown }>).ropa_department?.value ?? null; } catch { /* ignore */ }
      const text = (r.department && r.department.trim()) || (typeof answered === "string" ? answered : "");
      return text ? [{ id: r.id, organisation_id: r.organisation_id, department: text }] : [];
    });
    const at = new Date().toISOString();
    const nodeFor = (org: number, parent: number | null, name: string): number => {
      const found = db.query("SELECT id FROM departments WHERE organisation_id = ? AND COALESCE(parent_id, 0) = ? AND name = ?")
        .get(org, parent ?? 0, name) as { id: number } | null;
      if (found) return found.id;
      return (db.query("INSERT INTO departments (organisation_id, parent_id, name, created_at) VALUES (?, ?, ?, ?) RETURNING id")
        .get(org, parent, name, at) as { id: number }).id;
    };
    const pretty = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
    for (const r of rows) {
      const dept = nodeFor(r.organisation_id, null, pretty(r.department));
      const sub = nodeFor(r.organisation_id, dept, "General");
      db.query("UPDATE processing_activities SET department_id = ? WHERE id = ?").run(sub, r.id);
    }
  },

  // 8 — ROPA workflow upgrade: signing authority, the evaluation record (DPIA decision, approval),
  //     risks, auditor findings; "responsible" becomes "process_owner" and "in_review" becomes "evaluation".
  () => {
    const addColumn = (table: string, column: string, ddl: string) => {
      const cols = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addColumn("processing_activities", "signing_authority_person_id", "signing_authority_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL");
    addColumn("processing_activities", "dpia_decision", "dpia_decision TEXT");
    addColumn("processing_activities", "dpia_decision_note", "dpia_decision_note TEXT");
    addColumn("processing_activities", "dpia_triggers", "dpia_triggers TEXT");
    addColumn("processing_activities", "dpia_decided_by", "dpia_decided_by TEXT");
    addColumn("processing_activities", "dpia_decided_at", "dpia_decided_at TEXT");
    addColumn("processing_activities", "approved_by", "approved_by TEXT");
    addColumn("processing_activities", "approved_at", "approved_at TEXT");
    addColumn("processing_activities", "approval_comment", "approval_comment TEXT");

    db.exec(`
      CREATE TABLE IF NOT EXISTS risks (
        id INTEGER PRIMARY KEY,
        organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        likelihood INTEGER NOT NULL CHECK (likelihood BETWEEN 1 AND 5),
        impact INTEGER NOT NULL CHECK (impact BETWEEN 1 AND 5),
        treatment TEXT NOT NULL DEFAULT 'mitigate',
        treatment_plan TEXT,
        owner TEXT,
        status TEXT NOT NULL DEFAULT 'proposed',
        source TEXT NOT NULL DEFAULT 'manual',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_risks_activity ON risks (activity_id);
      CREATE TABLE IF NOT EXISTS audit_findings (
        id INTEGER PRIMARY KEY,
        organisation_id INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        activity_id INTEGER NOT NULL REFERENCES processing_activities(id) ON DELETE CASCADE,
        severity TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        raised_by TEXT NOT NULL,
        response TEXT,
        responded_by TEXT,
        responded_at TEXT,
        closed_by TEXT,
        closed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_findings_activity ON audit_findings (activity_id);

      UPDATE assignments SET role = 'process_owner' WHERE role = 'responsible';
      UPDATE processing_activities SET status = 'evaluation' WHERE status = 'in_review';
      UPDATE processing_activities SET signing_authority_person_id = (
        SELECT d.hod_person_id FROM departments d WHERE d.id = processing_activities.department_id)
        WHERE signing_authority_person_id IS NULL AND department_id IS NOT NULL;`);
  },
];

function migrate() {
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      MIGRATIONS[i]();
      db.exec(`PRAGMA user_version = ${i + 1}`);
    })();
  }
}

migrate();

export const now = () => new Date().toISOString();
const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(s: string | null): T | null => (s === null ? null : (JSON.parse(s) as T));

export function audit(assessmentId: number, actor: string, action: string, detail: unknown) {
  db.query("INSERT INTO audit_log (assessment_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?)")
    .run(assessmentId, actor, action, json(detail), now());
}

/** Register events belong to the organisation, not to any one assessment. */
export function auditOrg(organisationId: number | null, actor: string, action: string, detail: unknown) {
  db.query("INSERT INTO audit_log (organisation_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?)")
    .run(organisationId || null, actor, action, json(detail), now());
}

// ---------- assessments ----------
export interface AssessmentRow {
  id: number;
  organisation_id: number | null;
  name: string;
  business_description: string | null;
  scope_statement: string | null;
  framework_versions: Record<string, string>;
  created_at: string;
}

export function createAssessment(name: string, actor: string, organisationId?: number | null): AssessmentRow {
  const versions = Object.fromEntries(FRAMEWORKS.map((f) => [f.id, f.version]));
  // An assessment without an organisation gets one, so the register always has somewhere to live.
  const orgId = organisationId ?? (db.query("INSERT INTO organisations (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id")
    .get(name, actor, now()) as { id: number }).id;
  const row = db.query("INSERT INTO assessments (name, framework_versions, created_at, organisation_id) VALUES (?, ?, ?, ?) RETURNING id")
    .get(name, json(versions), now(), orgId) as { id: number };
  audit(row.id, actor, "assessment.create", { name, framework_versions: versions });
  return getAssessment(row.id)!;
}

export function getAssessment(id: number): AssessmentRow | null {
  const r = db.query("SELECT * FROM assessments WHERE id = ?").get(id) as (Omit<AssessmentRow, "framework_versions"> & { framework_versions: string }) | null;
  return r ? { ...r, framework_versions: JSON.parse(r.framework_versions) } : null;
}

export function listAssessments() {
  return db.query(`
    SELECT a.id, a.name, a.created_at, a.organisation_id,
      (SELECT COUNT(*) FROM answers WHERE assessment_id = a.id) AS answers,
      (SELECT COUNT(*) FROM tasks WHERE assessment_id = a.id AND status = 'open') AS open_tasks
    FROM assessments a ORDER BY a.id DESC`).all();
}

export function updateAssessment(id: number, fields: { scope_statement?: string; business_description?: string }) {
  if (fields.scope_statement !== undefined) db.query("UPDATE assessments SET scope_statement = ? WHERE id = ?").run(fields.scope_statement, id);
  if (fields.business_description !== undefined) db.query("UPDATE assessments SET business_description = ? WHERE id = ?").run(fields.business_description, id);
}

// ---------- answers ----------
export function getAnswers(assessmentId: number): AnswerMap {
  const rows = db.query("SELECT * FROM answers WHERE assessment_id = ?").all(assessmentId) as {
    question_id: string; value: string | null; unknown: number; provenance: Provenance; note: string | null; updated_at: string;
  }[];
  return Object.fromEntries(rows.map((r) => [r.question_id, {
    question_id: r.question_id,
    value: parse<AnswerValue>(r.value),
    unknown: !!r.unknown,
    provenance: r.provenance,
    note: r.note,
    updated_at: r.updated_at,
  } satisfies Answer]));
}

export function saveAnswer(
  assessmentId: number, questionId: string,
  a: { value: AnswerValue; unknown: boolean; provenance: Provenance; note: string | null }, actor: string,
) {
  db.query(`
    INSERT INTO answers (assessment_id, question_id, value, unknown, provenance, note, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (assessment_id, question_id) DO UPDATE SET
      value = excluded.value, unknown = excluded.unknown, provenance = excluded.provenance,
      note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(assessmentId, questionId, json(a.value), a.unknown ? 1 : 0, a.provenance, a.note, actor, now());
  audit(assessmentId, actor, "answer.save", { question_id: questionId, ...a });
}

export function setProvenance(assessmentId: number, questionId: string, provenance: Provenance, note: string | null, actor: string) {
  db.query("UPDATE answers SET provenance = ?, note = COALESCE(?, note), updated_by = ? WHERE assessment_id = ? AND question_id = ?")
    .run(provenance, note, actor, assessmentId, questionId);
  audit(assessmentId, actor, "answer.provenance", { question_id: questionId, provenance, note });
}

// ---------- suggestions ----------
export interface SuggestionRow {
  question_id: string;
  value: AnswerValue;
  rationale: string | null;
  confidence: string | null;
  status: string;
}

export function replaceSuggestions(assessmentId: number, items: Omit<SuggestionRow, "status">[]) {
  db.transaction(() => {
    db.query("DELETE FROM suggestions WHERE assessment_id = ? AND status = 'pending'").run(assessmentId);
    const stmt = db.query(`INSERT INTO suggestions (assessment_id, question_id, value, rationale, confidence, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT (assessment_id, question_id) DO UPDATE SET
      value = excluded.value, rationale = excluded.rationale, confidence = excluded.confidence, status = 'pending', created_at = excluded.created_at`);
    for (const s of items) stmt.run(assessmentId, s.question_id, json(s.value), s.rationale, s.confidence, now());
  })();
}

export function getSuggestions(assessmentId: number): SuggestionRow[] {
  return (db.query("SELECT question_id, value, rationale, confidence, status FROM suggestions WHERE assessment_id = ? AND status = 'pending'")
    .all(assessmentId) as (Omit<SuggestionRow, "value"> & { value: string })[]).map((r) => ({ ...r, value: JSON.parse(r.value) }));
}

export function setSuggestionStatus(assessmentId: number, questionId: string, status: "accepted" | "dismissed") {
  db.query("UPDATE suggestions SET status = ? WHERE assessment_id = ? AND question_id = ?").run(status, assessmentId, questionId);
}

// ---------- tasks ----------
export function openTask(assessmentId: number, questionId: string, title: string, assignee: string | null) {
  const existing = db.query("SELECT id FROM tasks WHERE assessment_id = ? AND question_id = ? AND status = 'open'").get(assessmentId, questionId) as { id: number } | null;
  if (existing) {
    db.query("UPDATE tasks SET assignee = COALESCE(?, assignee) WHERE id = ?").run(assignee, existing.id);
    return;
  }
  db.query("INSERT INTO tasks (assessment_id, question_id, title, assignee, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(assessmentId, questionId, title, assignee, now());
}

export function resolveTasksFor(assessmentId: number, questionId: string) {
  db.query("UPDATE tasks SET status = 'done', resolved_at = ? WHERE assessment_id = ? AND question_id = ? AND status = 'open'")
    .run(now(), assessmentId, questionId);
}

export function listTasks(assessmentId: number) {
  return db.query("SELECT * FROM tasks WHERE assessment_id = ? ORDER BY status DESC, id DESC").all(assessmentId);
}

export function updateTask(id: number, fields: { assignee?: string; status?: "open" | "done" }) {
  if (fields.assignee !== undefined) db.query("UPDATE tasks SET assignee = ? WHERE id = ?").run(fields.assignee, id);
  if (fields.status) db.query("UPDATE tasks SET status = ?, resolved_at = ? WHERE id = ?").run(fields.status, fields.status === "done" ? now() : null, id);
}

// ---------- scope & overrides ----------
export function getScope(assessmentId: number): Record<string, boolean> {
  const rows = db.query("SELECT framework_id, in_scope FROM scope WHERE assessment_id = ?").all(assessmentId) as { framework_id: string; in_scope: number }[];
  return Object.fromEntries(rows.map((r) => [r.framework_id, !!r.in_scope]));
}

export function setScope(assessmentId: number, frameworkId: string, inScope: boolean, actor: string) {
  db.query(`INSERT INTO scope (assessment_id, framework_id, in_scope, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (assessment_id, framework_id) DO UPDATE SET in_scope = excluded.in_scope, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(assessmentId, frameworkId, inScope ? 1 : 0, actor, now());
  audit(assessmentId, actor, "scope.set", { framework_id: frameworkId, in_scope: inScope });
}

export interface OverrideRow {
  id: number;
  framework_id: string;
  original: unknown;
  new_status: string;
  reason: string;
  actor: string;
  created_at: string;
}

export function addOverride(assessmentId: number, frameworkId: string, original: unknown, newStatus: string, reason: string, actor: string) {
  db.query("INSERT INTO overrides (assessment_id, framework_id, original, new_status, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(assessmentId, frameworkId, json(original), newStatus, reason, actor, now());
  audit(assessmentId, actor, "applicability.override", { framework_id: frameworkId, new_status: newStatus, reason });
}

export function getOverrides(assessmentId: number): OverrideRow[] {
  return (db.query("SELECT * FROM overrides WHERE assessment_id = ? ORDER BY id").all(assessmentId) as (Omit<OverrideRow, "original"> & { original: string })[])
    .map((r) => ({ ...r, original: JSON.parse(r.original) }));
}

// ---------- exclusions & custom requirements ----------
export function getExclusions(assessmentId: number, frameworkId: string): Map<string, ExclusionRecord> {
  const rows = db.query("SELECT * FROM exclusions WHERE assessment_id = ? AND framework_id = ? AND revoked_at IS NULL")
    .all(assessmentId, frameworkId) as (ExclusionRecord & { ref: string })[];
  return new Map(rows.map((r) => [r.ref, r]));
}

export function addExclusion(
  assessmentId: number, frameworkId: string, ref: string,
  e: { justification: string; approver: string; approval_date: string; review_date: string; llm_verdict: unknown }, actor: string,
) {
  db.transaction(() => {
    db.query("UPDATE exclusions SET revoked_at = ?, revoked_by = ? WHERE assessment_id = ? AND framework_id = ? AND ref = ? AND revoked_at IS NULL")
      .run(now(), actor, assessmentId, frameworkId, ref);
    db.query(`INSERT INTO exclusions (assessment_id, framework_id, ref, justification, approver, approval_date, review_date, llm_verdict, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(assessmentId, frameworkId, ref, e.justification, e.approver, e.approval_date, e.review_date, e.llm_verdict === null ? null : json(e.llm_verdict), actor, now());
  })();
  audit(assessmentId, actor, "requirement.exclude", { framework_id: frameworkId, ref, ...e });
}

export function revokeExclusion(assessmentId: number, id: number, actor: string) {
  db.query("UPDATE exclusions SET revoked_at = ?, revoked_by = ? WHERE id = ? AND assessment_id = ?").run(now(), actor, id, assessmentId);
  audit(assessmentId, actor, "requirement.exclusion_revoked", { exclusion_id: id });
}

export function getCustomRequirements(assessmentId: number): CustomRequirement[] {
  return db.query("SELECT * FROM custom_requirements WHERE assessment_id = ?").all(assessmentId) as CustomRequirement[];
}

export function addCustomRequirement(assessmentId: number, c: Omit<CustomRequirement, "id">, actor: string) {
  db.query(`INSERT INTO custom_requirements (assessment_id, framework_id, ref, title, owner, evidence_expectation, test_procedure, origin, tailors_ref, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(assessmentId, c.framework_id, c.ref, c.title, c.owner, c.evidence_expectation, c.test_procedure, c.origin, c.tailors_ref, actor, now());
  audit(assessmentId, actor, "requirement.custom_add", c);
}

// ---------- findings ----------
export interface FindingRow {
  framework_id: string;
  ref: string;
  current_practice: string | null;
  evidence: string | null;
  llm: unknown;
  llm_input_hash: string | null;
  implementation_status: string | null;
  design_score: number | null;
  operating_score: number | null;
  maturity: string | null;
  consultant_notes: string | null;
  updated_at: string;
}

export function getFindings(assessmentId: number, frameworkId?: string): FindingRow[] {
  const rows = (frameworkId
    ? db.query("SELECT * FROM findings WHERE assessment_id = ? AND framework_id = ?").all(assessmentId, frameworkId)
    : db.query("SELECT * FROM findings WHERE assessment_id = ?").all(assessmentId)) as (Omit<FindingRow, "llm"> & { llm: string | null })[];
  return rows.map((r) => ({ ...r, llm: parse(r.llm) }));
}

export function upsertFinding(
  assessmentId: number, frameworkId: string, ref: string,
  f: Partial<Omit<FindingRow, "framework_id" | "ref" | "updated_at">>, actor: string,
) {
  db.query(`INSERT INTO findings (assessment_id, framework_id, ref, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (assessment_id, framework_id, ref) DO NOTHING`).run(assessmentId, frameworkId, ref, actor, now());
  const cols = Object.entries(f).filter(([, v]) => v !== undefined);
  for (const [col, v] of cols) {
    if (!["current_practice", "evidence", "llm", "llm_input_hash", "implementation_status", "design_score", "operating_score", "maturity", "consultant_notes"].includes(col)) continue;
    db.query(`UPDATE findings SET ${col} = ?, updated_by = ?, updated_at = ? WHERE assessment_id = ? AND framework_id = ? AND ref = ?`)
      .run(col === "llm" ? json(v) : (v as string | number | null), actor, now(), assessmentId, frameworkId, ref);
  }
  audit(assessmentId, actor, "finding.update", { framework_id: frameworkId, ref, fields: cols.map(([k]) => k) });
}

// ---------- LLM reviews ----------
export function saveReview(assessmentId: number, kind: string, inputHash: string, output: unknown, model: string) {
  db.query("INSERT INTO llm_reviews (assessment_id, kind, input_hash, output, model, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(assessmentId, kind, inputHash, json(output), model, now());
}

export function saveOrgReview(organisationId: number, kind: string, inputHash: string, output: unknown, model: string) {
  db.query("INSERT INTO llm_reviews (organisation_id, kind, input_hash, output, model, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(organisationId, kind, inputHash, json(output), model, now());
}

export function latestOrgReview(organisationId: number, kind: string) {
  const r = db.query("SELECT * FROM llm_reviews WHERE organisation_id = ? AND kind = ? ORDER BY id DESC LIMIT 1").get(organisationId, kind) as
    { input_hash: string; output: string; model: string; created_at: string } | null;
  return r ? { ...r, output: JSON.parse(r.output) } : null;
}

export function latestReview(assessmentId: number, kind: string) {
  const r = db.query("SELECT * FROM llm_reviews WHERE assessment_id = ? AND kind = ? ORDER BY id DESC LIMIT 1").get(assessmentId, kind) as
    { input_hash: string; output: string; model: string; created_at: string } | null;
  return r ? { ...r, output: JSON.parse(r.output) } : null;
}

export function getAudit(assessmentId: number) {
  return (db.query("SELECT * FROM audit_log WHERE assessment_id = ? ORDER BY id DESC LIMIT 500").all(assessmentId) as { detail: string }[])
    .map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
}


export interface UsageRecord {
  organisation_id: number | null;
  assessment_id: number | null;
  task: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  cost_usd: number;
  duration_ms: number;
}

export function recordUsage(u: UsageRecord) {
  db.query(`INSERT INTO llm_usage (organisation_id, assessment_id, task, model, input_tokens, output_tokens,
      cache_read_tokens, cache_write_tokens, reasoning_tokens, cost_usd, duration_ms, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(u.organisation_id, u.assessment_id, u.task, u.model, u.input_tokens, u.output_tokens,
      u.cache_read_tokens, u.cache_write_tokens, u.reasoning_tokens, u.cost_usd, u.duration_ms, now());
}

/** Spend by task, and by organisation — what a SaaS bills against. */
export function usageSummary(organisationId?: number) {
  const where = organisationId ? "WHERE organisation_id = ?" : "";
  const params = organisationId ? [organisationId] : [];
  return {
    by_task: db.query(`SELECT task, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens, SUM(reasoning_tokens) AS reasoning_tokens,
        ROUND(SUM(cost_usd), 4) AS cost_usd, ROUND(AVG(duration_ms) / 1000.0, 1) AS avg_seconds
      FROM llm_usage ${where} GROUP BY task ORDER BY cost_usd DESC`).all(...params),
    totals: db.query(`SELECT COUNT(*) AS calls, ROUND(SUM(cost_usd), 4) AS cost_usd,
        SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
      FROM llm_usage ${where}`).get(...params),
    by_org: organisationId ? null : db.query(`SELECT organisation_id, COUNT(*) AS calls, ROUND(SUM(cost_usd), 4) AS cost_usd
      FROM llm_usage GROUP BY organisation_id ORDER BY cost_usd DESC`).all(),
  };
}

export function getOrgAudit(organisationId: number) {
  return (db.query(`SELECT a.* FROM audit_log a
      LEFT JOIN assessments s ON s.id = a.assessment_id
      WHERE a.organisation_id = ? OR s.organisation_id = ?
      ORDER BY a.id DESC LIMIT 500`).all(organisationId, organisationId) as { detail: string }[])
    .map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
}
