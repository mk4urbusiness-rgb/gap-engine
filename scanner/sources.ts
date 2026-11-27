import { readdir, stat } from "node:fs/promises";
import { join, extname, basename } from "node:path";
import { Database } from "bun:sqlite";
import { confidenceOf, detectorsForHeader, scanText, type Match } from "./detect.ts";

export interface Finding {
  location: string;
  file_name: string | null;
  format: string | null;
  source_kind: "filesystem" | "file_share" | "database" | "endpoint";
  data_types: string[];
  match_counts: Record<string, number>;
  confidence: number | null;
  size_bytes: number | null;
  last_modified: string | null;
  owner: string | null;
  readable_by: string | null;
  change_frequency: string | null;
  parsed: boolean;
  masked_samples?: string[];
}

/** Text formats the scanner can read. Everything else is recorded by metadata only. */
const TEXT_EXTENSIONS = new Set([".csv", ".tsv", ".txt", ".json", ".ndjson", ".log", ".sql", ".md", ".xml", ".html", ".htm", ".yml", ".yaml"]);
const SKIP_DIRECTORIES = new Set(["node_modules", ".git", ".svn", "__pycache__", ".venv", "venv", "dist", "build", ".cache"]);

/** File names that suggest personal data even when the content cannot be parsed. */
const NAME_HINTS: { pattern: RegExp; detector: string }[] = [
  { pattern: /aadha?ar/i, detector: "aadhaar" },
  { pattern: /\bpan\b|pancard/i, detector: "pan_in" },
  { pattern: /kyc/i, detector: "government_id_hint" },
  { pattern: /payroll|salary|ctc/i, detector: "salary_term" },
  { pattern: /passport/i, detector: "passport_in" },
  { pattern: /employee|staff|hr[-_ ]/i, detector: "employee_id" },
  { pattern: /customer|client|member/i, detector: "name" },
  { pattern: /medical|health|diagnos/i, detector: "health_term" },
];

const toCounts = (matches: Match[]) => Object.fromEntries(matches.map((m) => [m.detector, m.count]));

export interface FsOptions {
  path: string;
  kind?: Finding["source_kind"];
  maxBytes?: number;
  samples?: boolean;
  maxFiles?: number;
}

export async function scanFilesystem(opts: FsOptions): Promise<{ findings: Finding[]; errors: string[]; filesSeen: number }> {
  const findings: Finding[] = [];
  const errors: string[] = [];
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const maxFiles = opts.maxFiles ?? 50_000;
  let filesSeen = 0;

  async function walk(dir: string) {
    if (filesSeen >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      errors.push(`${dir}: ${(e as Error).message}`);
      return;
    }
    for (const entry of entries) {
      if (filesSeen >= maxFiles) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      filesSeen++;

      let info;
      try {
        info = await stat(full);
      } catch (e) {
        errors.push(`${full}: ${(e as Error).message}`);
        continue;
      }

      const ext = extname(entry.name).toLowerCase();
      const readable = TEXT_EXTENSIONS.has(ext) && info.size <= maxBytes;
      const base = {
        location: full,
        file_name: basename(full),
        format: ext.replace(".", "") || null,
        source_kind: opts.kind ?? "filesystem" as const,
        size_bytes: info.size,
        last_modified: new Date(info.mtimeMs).toISOString(),
        owner: String(info.uid),
        // World-readable files are the ones worth surfacing first.
        readable_by: (info.mode & 0o004) ? "everyone" : (info.mode & 0o040) ? "group" : "owner",
        change_frequency: null,
      };

      if (!readable) {
        const hints = NAME_HINTS.filter((h) => h.pattern.test(entry.name));
        if (hints.length) {
          findings.push({
            ...base, parsed: false,
            data_types: hints.map((h) => h.detector),
            match_counts: Object.fromEntries(hints.map((h) => [h.detector, 0])),
            confidence: 0.25,
          });
        }
        continue;
      }

      try {
        const text = await Bun.file(full).text();
        const headerLine = text.slice(0, text.indexOf("\n") + 1 || 500);
        const matches = scanText(text, { samples: opts.samples, headerLine });
        if (!matches.length) continue;
        findings.push({
          ...base, parsed: true,
          data_types: matches.map((m) => m.detector),
          match_counts: toCounts(matches),
          confidence: confidenceOf(matches, /[,;\t]/.test(headerLine)),
          masked_samples: opts.samples ? matches.flatMap((m) => m.samples) : undefined,
        });
      } catch (e) {
        errors.push(`${full}: ${(e as Error).message}`);
      }
    }
  }

  await walk(opts.path);
  return { findings, errors, filesSeen };
}

export interface DbOptions {
  url: string;
  sampleRows?: number;
  samples?: boolean;
}

/**
 * Database scanning classifies each column by name, then confirms against a small sample of values.
 * Read-only credentials are expected; nothing is written and no full column is ever read.
 */
export async function scanDatabase(opts: DbOptions): Promise<{ findings: Finding[]; errors: string[] }> {
  const findings: Finding[] = [];
  const errors: string[] = [];
  const sampleRows = opts.sampleRows ?? 50;

  const record = (location: string, column: string, headerDetectors: string[], matches: Match[], rows: number | null) => {
    const counts = toCounts(matches);
    for (const d of headerDetectors) counts[d] ??= 0;
    const types = [...new Set([...headerDetectors, ...matches.map((m) => m.detector)])];
    if (!types.length) return;
    findings.push({
      location, file_name: column, format: "column", source_kind: "database",
      data_types: types, match_counts: counts,
      confidence: confidenceOf(matches, headerDetectors.length > 0),
      size_bytes: null, last_modified: null, owner: null, readable_by: null,
      change_frequency: null, parsed: true,
      masked_samples: opts.samples ? matches.flatMap((m) => m.samples) : undefined,
      ...(rows === null ? {} : {}),
    });
  };

  if (opts.url.startsWith("sqlite:") || opts.url.endsWith(".sqlite") || opts.url.endsWith(".db")) {
    const file = opts.url.replace(/^sqlite:(\/\/)?/, "");
    const db = new Database(file, { readonly: true });
    const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
    for (const t of tables) {
      const columns = db.query(`PRAGMA table_info(${JSON.stringify(t.name)})`).all() as { name: string }[];
      for (const c of columns) {
        const headerDetectors = detectorsForHeader(c.name);
        let matches: Match[] = [];
        try {
          const rows = db.query(`SELECT ${JSON.stringify(c.name)} AS v FROM ${JSON.stringify(t.name)} WHERE ${JSON.stringify(c.name)} IS NOT NULL LIMIT ?`).all(sampleRows) as { v: unknown }[];
          matches = scanText(rows.map((r) => String(r.v)).join("\n"), { samples: opts.samples, headerLine: c.name });
        } catch (e) {
          errors.push(`${t.name}.${c.name}: ${(e as Error).message}`);
        }
        record(`sqlite.${t.name}.${c.name}`, c.name, headerDetectors, matches, null);
      }
    }
    db.close();
    return { findings, errors };
  }

  if (opts.url.startsWith("postgres://") || opts.url.startsWith("postgresql://")) {
    const SQL = (Bun as unknown as { SQL: new (url: string) => any }).SQL;
    const sql = new SQL(opts.url);
    try {
      const columns = await sql`
        SELECT table_schema, table_name, column_name
        FROM information_schema.columns
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY table_schema, table_name, ordinal_position`;
      for (const col of columns as { table_schema: string; table_name: string; column_name: string }[]) {
        const headerDetectors = detectorsForHeader(col.column_name);
        let matches: Match[] = [];
        try {
          const ident = `"${col.table_schema}"."${col.table_name}"."${col.column_name}"`.replace(/"/g, '"');
          const rows = await sql.unsafe(
            `SELECT "${col.column_name}"::text AS v FROM "${col.table_schema}"."${col.table_name}" WHERE "${col.column_name}" IS NOT NULL LIMIT ${sampleRows}`,
          );
          matches = scanText((rows as { v: string }[]).map((r) => r.v).join("\n"), { samples: opts.samples, headerLine: col.column_name });
          void ident;
        } catch (e) {
          errors.push(`${col.table_name}.${col.column_name}: ${(e as Error).message}`);
        }
        record(`${col.table_schema}.${col.table_name}.${col.column_name}`, col.column_name, headerDetectors, matches, null);
      }
    } finally {
      await sql.end?.();
    }
    return { findings, errors };
  }

  throw new Error(`Unsupported database URL. Supported: sqlite:<file>, postgres://…  (MySQL and SQL Server are not implemented yet.)`);
}

/**
 * Change cadence needs two scans. With a baseline the scanner reports what moved; without one it
 * reports last-modified and nothing more, rather than inventing a frequency.
 */
export function applyBaseline(findings: Finding[], baseline: { findings: Finding[] } | null): Finding[] {
  if (!baseline) return findings;
  const previous = new Map(baseline.findings.map((f) => [f.location, f]));
  const dayMs = 86_400_000;
  return findings.map((f) => {
    const before = previous.get(f.location);
    if (!before) return { ...f, change_frequency: "new_since_baseline" };
    if (before.last_modified === f.last_modified) return { ...f, change_frequency: "unchanged" };
    if (!before.last_modified || !f.last_modified) return { ...f, change_frequency: "changed" };
    const days = (Date.parse(f.last_modified) - Date.parse(before.last_modified)) / dayMs;
    const band = days <= 1 ? "daily_or_faster" : days <= 7 ? "weekly" : days <= 31 ? "monthly" : "less_than_monthly";
    return { ...f, change_frequency: band };
  });
}
