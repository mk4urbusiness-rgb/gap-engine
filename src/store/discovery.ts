import { auditOrg, db, now } from "../db.ts";

const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (s === null || s === undefined) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

export interface ScanRow {
  id: number;
  organisation_id: number;
  host: string;
  scanner_version: string;
  report_hash: string;
  started_at: string | null;
  completed_at: string | null;
  targets: unknown[];
  finding_count: number;
  baseline_report_hash: string | null;
  imported_by: string;
  imported_at: string;
}

export interface FindingRow {
  id: number;
  scan_id: number;
  cluster_id: number | null;
  location: string;
  file_name: string | null;
  format: string | null;
  source_kind: string;
  data_types: string[];
  match_counts: Record<string, number>;
  confidence: number | null;
  size_bytes: number | null;
  last_modified: string | null;
  owner: string | null;
  readable_by: string | null;
  change_frequency: string | null;
  parsed: number;
  status: string;
  asset_id: number | null;
  notes: string | null;
}

export interface ClusterRow {
  id: number;
  scan_id: number;
  name: string;
  description: string | null;
  store_kind: string | null;
  key_prefix: string | null;
  data_types: string[];
  finding_count: number;
  total_matches: number;
  confidence: string | null;
  false_positive_risk: string | null;
  suggested_activity: unknown;
  status: string;
  asset_id: number | null;
  activity_id: number | null;
}

export interface ImportFinding {
  location: string;
  file_name?: string | null;
  format?: string | null;
  source_kind: string;
  data_types: string[];
  match_counts: Record<string, number>;
  confidence?: number | null;
  size_bytes?: number | null;
  last_modified?: string | null;
  owner?: string | null;
  readable_by?: string | null;
  change_frequency?: string | null;
  parsed?: boolean;
}

export function importScan(
  orgId: number,
  report: {
    host: string;
    scanner_version: string;
    started_at?: string | null;
    completed_at?: string | null;
    targets?: unknown[];
    baseline_report_hash?: string | null;
    findings: ImportFinding[];
  },
  actor: string,
) {
  const hash = new Bun.CryptoHasher("sha256").update(json(report)).digest("hex");
  const existing = db.query("SELECT id FROM scans WHERE organisation_id = ? AND report_hash = ?").get(orgId, hash) as { id: number } | null;
  if (existing) return { scan_id: existing.id, imported: 0, duplicate: true };

  const scanId = db.transaction(() => {
    const scan = db.query(`INSERT INTO scans (organisation_id, host, scanner_version, report_hash, started_at, completed_at,
        targets, finding_count, baseline_report_hash, imported_by, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .get(orgId, report.host, report.scanner_version, hash, report.started_at ?? null, report.completed_at ?? null,
        json(report.targets ?? []), report.findings.length, report.baseline_report_hash ?? null, actor, now()) as { id: number };
    const stmt = db.query(`INSERT INTO scan_findings (scan_id, location, file_name, format, source_kind, data_types,
        match_counts, confidence, size_bytes, last_modified, owner, readable_by, change_frequency, parsed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const f of report.findings) {
      stmt.run(scan.id, f.location, f.file_name ?? null, f.format ?? null, f.source_kind, json(f.data_types),
        json(f.match_counts), f.confidence ?? null, f.size_bytes ?? null, f.last_modified ?? null,
        f.owner ?? null, f.readable_by ?? null, f.change_frequency ?? null, f.parsed === false ? 0 : 1);
    }
    return scan.id;
  })();

  auditOrg(orgId, actor, "discovery.import", { scan_id: scanId, host: report.host, findings: report.findings.length });
  return { scan_id: scanId, imported: report.findings.length, duplicate: false };
}

const hydrateScan = (r: Record<string, unknown>): ScanRow => ({ ...(r as unknown as ScanRow), targets: parse(r.targets as string, []) });
const hydrateFinding = (r: Record<string, unknown>): FindingRow => ({
  ...(r as unknown as FindingRow),
  data_types: parse(r.data_types as string, [] as string[]),
  match_counts: parse(r.match_counts as string, {} as Record<string, number>),
});
const hydrateCluster = (r: Record<string, unknown>): ClusterRow => ({
  ...(r as unknown as ClusterRow),
  data_types: parse(r.data_types as string, [] as string[]),
  suggested_activity: parse(r.suggested_activity as string, null),
});

export const listScans = (orgId: number) =>
  (db.query("SELECT * FROM scans WHERE organisation_id = ? ORDER BY id DESC").all(orgId) as Record<string, unknown>[]).map(hydrateScan);

export const getScan = (id: number) => {
  const r = db.query("SELECT * FROM scans WHERE id = ?").get(id) as Record<string, unknown> | null;
  return r ? hydrateScan(r) : null;
};

export const listFindings = (scanId: number, opts: { status?: string; clusterId?: number; limit?: number; offset?: number } = {}) => {
  const where = ["scan_id = ?"];
  const params: (string | number)[] = [scanId];
  if (opts.status) { where.push("status = ?"); params.push(opts.status); }
  if (opts.clusterId !== undefined) { where.push("cluster_id = ?"); params.push(opts.clusterId); }
  const rows = db.query(`SELECT * FROM scan_findings WHERE ${where.join(" AND ")} ORDER BY id LIMIT ? OFFSET ?`)
    .all(...params, opts.limit ?? 200, opts.offset ?? 0) as Record<string, unknown>[];
  return rows.map(hydrateFinding);
};

export const countFindings = (scanId: number) =>
  db.query("SELECT status, COUNT(*) AS n FROM scan_findings WHERE scan_id = ? GROUP BY status").all(scanId) as { status: string; n: number }[];

/**
 * Deterministic pre-aggregation. A scan can return six figures of findings; the model only ever sees
 * these groups, never the raw list.
 */
export function aggregateForClustering(scanId: number, limit = 150) {
  const rows = db.query(`SELECT location, file_name, format, source_kind, data_types, match_counts, size_bytes, last_modified
    FROM scan_findings WHERE scan_id = ? AND status = 'pending'`).all(scanId) as Record<string, unknown>[];
  const groups = new Map<string, {
    key: string; source_kind: string; formats: Set<string>; data_types: Set<string>;
    files: number; matches: number; newest: string | null; oldest: string | null; examples: string[];
  }>();

  for (const raw of rows) {
    const f = hydrateFinding(raw);
    // Group by parent directory, or by table for database findings.
    const key = f.source_kind === "database"
      ? f.location.split(".").slice(0, 3).join(".")
      : f.location.replace(/\\/g, "/").split("/").slice(0, -1).join("/") || "/";
    const g = groups.get(key) ?? {
      key, source_kind: f.source_kind, formats: new Set<string>(), data_types: new Set<string>(),
      files: 0, matches: 0, newest: null, oldest: null, examples: [],
    };
    g.files++;
    g.matches += Object.values(f.match_counts).reduce((s, n) => s + n, 0);
    if (f.format) g.formats.add(f.format);
    for (const t of f.data_types) g.data_types.add(t);
    if (f.last_modified) {
      if (!g.newest || f.last_modified > g.newest) g.newest = f.last_modified;
      if (!g.oldest || f.last_modified < g.oldest) g.oldest = f.last_modified;
    }
    if (g.examples.length < 3 && f.file_name) g.examples.push(f.file_name);
    groups.set(key, g);
  }

  return [...groups.values()]
    .sort((a, b) => b.matches - a.matches)
    .slice(0, limit)
    .map((g) => ({
      key: g.key, source_kind: g.source_kind, formats: [...g.formats], data_types: [...g.data_types],
      files: g.files, matches: g.matches, newest: g.newest, oldest: g.oldest, example_names: g.examples,
    }));
}

export function saveClusters(
  scanId: number,
  clusters: { name: string; description?: string; store_kind?: string; key_prefix: string; data_types: string[]; confidence?: string; false_positive_risk?: string; suggested_activity?: unknown }[],
) {
  db.transaction(() => {
    db.query("DELETE FROM scan_clusters WHERE scan_id = ? AND status = 'pending'").run(scanId);
    db.query("UPDATE scan_findings SET cluster_id = NULL WHERE scan_id = ? AND status = 'pending'").run(scanId);
    for (const c of clusters) {
      const row = db.query(`INSERT INTO scan_clusters (scan_id, name, description, store_kind, key_prefix, data_types,
          confidence, false_positive_risk, suggested_activity, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .get(scanId, c.name, c.description ?? null, c.store_kind ?? null, c.key_prefix, json(c.data_types),
          c.confidence ?? null, c.false_positive_risk ?? null, c.suggested_activity ? json(c.suggested_activity) : null, now()) as { id: number };
      db.query("UPDATE scan_findings SET cluster_id = ? WHERE scan_id = ? AND cluster_id IS NULL AND status = 'pending' AND location LIKE ?")
        .run(row.id, scanId, `${c.key_prefix}%`);
      const stats = db.query("SELECT COUNT(*) AS n FROM scan_findings WHERE cluster_id = ?").get(row.id) as { n: number };
      db.query("UPDATE scan_clusters SET finding_count = ? WHERE id = ?").run(stats.n, row.id);
    }
  })();
}

export const listClusters = (scanId: number) =>
  (db.query("SELECT * FROM scan_clusters WHERE scan_id = ? ORDER BY finding_count DESC").all(scanId) as Record<string, unknown>[]).map(hydrateCluster);

export const getCluster = (id: number) => {
  const r = db.query("SELECT * FROM scan_clusters WHERE id = ?").get(id) as Record<string, unknown> | null;
  return r ? hydrateCluster(r) : null;
};

export function setFindingStatus(scanId: number, ids: number[], status: "accepted" | "rejected" | "pending") {
  const stmt = db.query("UPDATE scan_findings SET status = ? WHERE id = ? AND scan_id = ?");
  db.transaction(() => { for (const id of ids) stmt.run(status, id, scanId); })();
}

export function setClusterStatus(clusterId: number, status: string, extra: { asset_id?: number; activity_id?: number } = {}) {
  db.query("UPDATE scan_clusters SET status = ?, asset_id = COALESCE(?, asset_id), activity_id = COALESCE(?, activity_id) WHERE id = ?")
    .run(status, extra.asset_id ?? null, extra.activity_id ?? null, clusterId);
  const findingStatus = status === "rejected" ? "rejected" : "accepted";
  db.query("UPDATE scan_findings SET status = ?, asset_id = COALESCE(?, asset_id) WHERE cluster_id = ?")
    .run(findingStatus, extra.asset_id ?? null, clusterId);
}
