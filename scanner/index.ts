#!/usr/bin/env bun
/**
 * gap-scan — local PII discovery.
 *
 * Runs entirely on the machine it is invoked on and writes a JSON report of metadata: where personal
 * data appears, in what format, of what kind, and how much. It never transmits anything, and never
 * writes identifier values into the report — samples, if requested, are masked to the last four
 * characters.
 */
import { applyBaseline, scanDatabase, scanFilesystem, type Finding } from "./sources.ts";

export const SCANNER_VERSION = "1.0.0";

interface Args {
  paths: string[];
  shares: string[];
  databases: string[];
  out: string;
  baseline: string | null;
  samples: boolean;
  maxBytes: number;
  maxFiles: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { paths: [], shares: [], databases: [], out: "scan-report.json", baseline: null, samples: false, maxBytes: 20 * 1024 * 1024, maxFiles: 50_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--path") args.paths.push(next());
    else if (a === "--share") args.shares.push(next());
    else if (a === "--db") args.databases.push(next());
    else if (a === "--out") args.out = next();
    else if (a === "--baseline") args.baseline = next();
    else if (a === "--samples") args.samples = true;
    else if (a === "--max-mb") args.maxBytes = Number(next()) * 1024 * 1024;
    else if (a === "--max-files") args.maxFiles = Number(next());
    else if (a === "--help" || a === "-h") { usage(); process.exit(0); }
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!args.paths.length && !args.shares.length && !args.databases.length) { usage(); process.exit(1); }
  return args;
}

function usage() {
  console.log(`gap-scan ${SCANNER_VERSION} — find where personal data lives, without collecting any of it.

Usage:
  gap-scan --path /srv/data [--path ...] [options]
  gap-scan --share /mnt/hr-share
  gap-scan --db postgres://readonly@host/db
  gap-scan --db sqlite:/var/data/app.sqlite

Options:
  --out <file>        Where to write the report (default scan-report.json)
  --baseline <file>   A previous report; enables change-frequency reporting
  --samples           Include masked samples (last four characters only). Off by default.
  --max-mb <n>        Skip files larger than this (default 20)
  --max-files <n>     Stop after this many files (default 50000)

The report contains file paths, names, formats, detected identifier types and counts.
It never contains personal data. Review it before sending it anywhere.`);
}

export async function runScan(args: Args) {
  const started = new Date().toISOString();
  const findings: Finding[] = [];
  const errors: string[] = [];
  const targets: { kind: string; target: string; findings: number }[] = [];

  for (const path of args.paths) {
    const r = await scanFilesystem({ path, kind: "filesystem", samples: args.samples, maxBytes: args.maxBytes, maxFiles: args.maxFiles });
    findings.push(...r.findings);
    errors.push(...r.errors);
    targets.push({ kind: "filesystem", target: path, findings: r.findings.length });
  }
  for (const path of args.shares) {
    const r = await scanFilesystem({ path, kind: "file_share", samples: args.samples, maxBytes: args.maxBytes, maxFiles: args.maxFiles });
    findings.push(...r.findings);
    errors.push(...r.errors);
    targets.push({ kind: "file_share", target: path, findings: r.findings.length });
  }
  for (const url of args.databases) {
    try {
      const r = await scanDatabase({ url, samples: args.samples });
      findings.push(...r.findings);
      errors.push(...r.errors);
      // The connection string can carry credentials, so only the scheme is recorded.
      targets.push({ kind: "database", target: url.split("://")[0], findings: r.findings.length });
    } catch (e) {
      errors.push(`${url.split("://")[0]}: ${(e as Error).message}`);
    }
  }

  let baseline: { findings: Finding[]; report_hash?: string } | null = null;
  if (args.baseline) {
    baseline = JSON.parse(await Bun.file(args.baseline).text());
  }

  return {
    report_version: 1 as const,
    host: process.env.HOSTNAME || (await hostname()),
    scanner_version: SCANNER_VERSION,
    started_at: started,
    completed_at: new Date().toISOString(),
    targets,
    baseline_report_hash: baseline?.report_hash ?? null,
    findings: applyBaseline(findings, baseline),
    errors,
  };
}

async function hostname(): Promise<string> {
  try {
    return (await Bun.$`hostname`.text()).trim() || "unknown-host";
  } catch {
    return "unknown-host";
  }
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const report = await runScan(args);
  await Bun.write(args.out, JSON.stringify(report, null, 2));

  const byType = new Map<string, number>();
  for (const f of report.findings) {
    for (const [type, count] of Object.entries(f.match_counts)) byType.set(type, (byType.get(type) ?? 0) + count);
  }
  console.log(`\nScanned ${report.targets.map((t) => t.target).join(", ")}`);
  console.log(`${report.findings.length} locations hold identifiers:`);
  for (const [type, count] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${type.padEnd(18)} ${count}`);
  }
  if (report.errors.length) console.log(`\n${report.errors.length} path(s) could not be read.`);
  console.log(`\nReport written to ${args.out}. It contains no personal data — review it, then import it.`);
}
