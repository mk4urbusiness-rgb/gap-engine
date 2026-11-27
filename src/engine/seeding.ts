import type { AnswerMap, AnswerValue } from "../types.ts";

/**
 * Ways to fill the inventory without typing it in. Discovery promotion covers what is on disk;
 * these cover what the client already told us elsewhere, and what they can paste from a spreadsheet.
 */

export interface AssetSuggestion {
  name: string;
  kind: string;
  provider?: string;
  hosting?: string;
  country?: string;
  description: string;
  /** Which answer this came from, so the consultant can see why it was suggested. */
  from: string;
}

const REGION_TO_COUNTRY: Record<string, string> = { india: "IN", eu: "DE", uk: "GB", us: "US", other: "OTHER" };

const CLOUD_PROVIDERS: Record<string, { name: string; provider: string }> = {
  aws: { name: "AWS account", provider: "AWS" },
  azure: { name: "Azure subscription", provider: "Microsoft Azure" },
  gcp: { name: "Google Cloud project", provider: "Google Cloud" },
  other_cloud: { name: "Cloud environment", provider: "Other cloud" },
};

/**
 * Starter assets derived from answers already given in the assessment: infrastructure, hosting
 * regions, premises and licence type. Suggestions only — nothing is created without a click.
 */
export function suggestAssets(answers: AnswerMap): AssetSuggestion[] {
  const arr = (id: string): string[] => {
    const v: AnswerValue | undefined = answers[id]?.value;
    return Array.isArray(v) ? v : [];
  };
  const str = (id: string) => (typeof answers[id]?.value === "string" ? (answers[id]!.value as string) : "");

  const out: AssetSuggestion[] = [];
  const regions = arr("a4_infra_regions");
  const primaryCountry = REGION_TO_COUNTRY[regions[0] ?? ""] ?? undefined;

  for (const infra of arr("a4_infrastructure")) {
    if (infra === "on_prem") {
      out.push({
        name: "Primary data centre", kind: "physical", hosting: "on_prem", country: primaryCountry,
        description: "On-premises infrastructure reported in the assessment.", from: "a4_infrastructure",
      });
      continue;
    }
    const cloud = CLOUD_PROVIDERS[infra];
    if (!cloud) continue;
    for (const region of regions.length ? regions : ["other"]) {
      out.push({
        name: `${cloud.name} (${region})`, kind: "cloud_storage", provider: cloud.provider, hosting: "cloud",
        country: REGION_TO_COUNTRY[region], description: `${cloud.provider} workloads hosting personal data in ${region}.`,
        from: "a4_infrastructure + a4_infra_regions",
      });
    }
  }

  const physical = str("iso_physical");
  if (physical === "office" || physical === "datacentre" || physical === "coworking") {
    out.push({
      name: physical === "coworking" ? "Shared office space" : "Office premises", kind: "physical",
      hosting: "on_prem", country: primaryCountry,
      description: "Premises reported in the ISO 27001 scoping questions.", from: "iso_physical",
    });
  }

  if (str("a4_card_acceptance") && str("a4_card_acceptance") !== "none") {
    out.push({
      name: "Payment acceptance channel", kind: "application", country: primaryCountry,
      description: "Card acceptance reported in the assessment; confirm the provider and integration.",
      from: "a4_card_acceptance",
    });
  }

  const licences = arr("a2_licences").filter((l) => l !== "none");
  if (licences.length) {
    out.push({
      name: "Core regulated business system", kind: "application", country: primaryCountry,
      description: `Placeholder for the system of record behind the ${licences.join(", ")} licence(s). Rename it to what the client actually calls it.`,
      from: "a2_licences",
    });
  }

  if (arr("a3_data_types").includes("employee_only") || arr("a3_data_types").length) {
    out.push({
      name: "HR / payroll system", kind: "application", country: primaryCountry,
      description: "Every organisation processes employee data somewhere.", from: "a3_data_types",
    });
  }

  // Never suggest the same name twice.
  const seen = new Set<string>();
  return out.filter((a) => !seen.has(a.name) && seen.add(a.name));
}

export interface PersonRow {
  name: string;
  email: string;
  department?: string;
  job_title?: string;
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/;

/**
 * Parses a pasted spreadsheet. Accepts comma, tab or semicolon separators, with or without a header
 * row, and works out which column is which rather than demanding a fixed order.
 */
export function parsePeople(text: string): { people: PersonRow[]; skipped: string[] } {
  const people: PersonRow[] = [];
  const skipped: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { people, skipped };

  const split = (line: string) => line.split(/\t|,|;/).map((c) => c.trim().replace(/^["']|["']$/g, ""));

  // A header row is one where several cells look like column labels. A single stray word such as
  // "not-an-email" inside real data must not be enough to swallow the first row.
  let header: string[] | null = null;
  const first = split(lines[0]).map((c) => c.toLowerCase());
  const headerish = first.filter((c) => /^(full |employee |first |last )?name$|mail|^depart|^team$|^function$|title|designation|^role$|position|business.?unit/.test(c)).length;
  if (headerish >= 2 && !first.some((c) => EMAIL.test(c))) header = first;

  const indexOf = (...patterns: RegExp[]) =>
    header ? header.findIndex((c) => patterns.some((p) => p.test(c))) : -1;

  const nameIdx = indexOf(/^name$|full.?name|employee.?name/);
  const emailIdx = indexOf(/mail/);
  const deptIdx = indexOf(/depart|team|function|business.?unit/);
  const titleIdx = indexOf(/title|designation|^role$|position/);

  for (const line of lines.slice(header ? 1 : 0)) {
    const cells = split(line);
    const email = (emailIdx >= 0 ? cells[emailIdx] : cells.find((c) => EMAIL.test(c))) ?? "";
    if (!EMAIL.test(email)) {
      skipped.push(line.slice(0, 80));
      continue;
    }
    const rest = cells.filter((c) => c !== email);
    const name = (nameIdx >= 0 ? cells[nameIdx] : rest[0]) || email.split("@")[0].replace(/[._]/g, " ");
    people.push({
      name: name.trim(),
      email: email.toLowerCase(),
      department: (deptIdx >= 0 ? cells[deptIdx] : rest[1]) || undefined,
      job_title: (titleIdx >= 0 ? cells[titleIdx] : rest[2]) || undefined,
    });
  }

  // Last one wins on duplicate addresses.
  const byEmail = new Map(people.map((p) => [p.email, p]));
  return { people: [...byEmail.values()], skipped };
}

export interface AssetImportRow {
  name: string;
  kind: string;
  provider?: string;
  country?: string;
  description?: string;
}

const KNOWN_KINDS = ["application", "database", "file_share", "endpoint", "saas", "cloud_storage", "physical"];

export function parseAssets(text: string): { assets: AssetImportRow[]; skipped: string[] } {
  const assets: AssetImportRow[] = [];
  const skipped: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const split = (line: string) => line.split(/\t|,|;/).map((c) => c.trim().replace(/^["']|["']$/g, ""));

  // Only a first cell that is literally a column label counts as a header; "System of record" in a
  // description must not cause the first real row to be dropped.
  let start = 0;
  const first = lines.length ? split(lines[0]).map((c) => c.toLowerCase()) : [];
  if (first.length && /^(name|asset|asset name|system|system name)$/.test(first[0])) start = 1;

  for (const line of lines.slice(start)) {
    const [name, kind, provider, country, description] = split(line);
    if (!name) {
      skipped.push(line.slice(0, 80));
      continue;
    }
    assets.push({
      name,
      kind: KNOWN_KINDS.includes((kind ?? "").toLowerCase()) ? kind.toLowerCase() : "application",
      provider: provider || undefined,
      country: country ? country.toUpperCase().slice(0, 5) : undefined,
      description: description || undefined,
    });
  }
  return { assets, skipped };
}

/** Assignees recorded on assessment tasks are already people the engagement knows about. */
export function peopleFromTasks(tasks: { assignee: string | null }[]): PersonRow[] {
  const found = new Map<string, PersonRow>();
  for (const t of tasks) {
    const a = t.assignee?.trim();
    if (!a || !EMAIL.test(a)) continue;
    found.set(a.toLowerCase(), { name: a.split("@")[0].replace(/[._]/g, " "), email: a.toLowerCase() });
  }
  return [...found.values()];
}

/** Suggestion field → the questionnaire question it answers. */
export const SUGGESTION_FIELD_TO_QUESTION: Record<string, string> = {
  name: "ropa_name",
  department: "ropa_department",
  record_type: "ropa_record_type",
  purpose: "ropa_purpose",
  purpose_category: "ropa_purpose_category",
  lawful_basis: "ropa_lawful_basis",
  dpdp_basis: "ropa_dpdp_basis",
  data_subject_categories: "ropa_data_subjects",
  data_categories: "ropa_data_categories",
  frequency: "ropa_frequency",
  cross_border: "ropa_cross_border",
  retention_period: "ropa_retention_period",
  retention_trigger: "ropa_retention_trigger",
};

/** The option values the model is allowed to use, taken from the live questionnaire. */
export function allowedValuesFor(questions: { id: string; options?: { value: string }[] }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [field, questionId] of Object.entries(SUGGESTION_FIELD_TO_QUESTION)) {
    const q = questions.find((x) => x.id === questionId);
    if (q?.options?.length) out[field] = q.options.map((o) => o.value);
  }
  return out;
}

export interface SuggestionAnswer {
  question_id: string;
  value: string | string[];
}

/**
 * Turns one suggested activity into answers, dropping anything that is not a valid option.
 * A dropped field simply stays unanswered, which the completeness check will surface.
 */
export function suggestionToAnswers(
  suggestion: Record<string, unknown>,
  questions: { id: string; type: string; options?: { value: string; exclusive?: boolean }[] }[],
): SuggestionAnswer[] {
  const out: SuggestionAnswer[] = [];
  for (const [field, questionId] of Object.entries(SUGGESTION_FIELD_TO_QUESTION)) {
    const q = questions.find((x) => x.id === questionId);
    const raw = suggestion[field];
    if (!q || raw === undefined || raw === null) continue;

    if (q.type === "text") {
      const text = String(raw).trim();
      if (text) out.push({ question_id: q.id, value: text });
      continue;
    }

    const allowed = new Set((q.options ?? []).map((o) => o.value));
    const values = (Array.isArray(raw) ? raw : [raw]).map(String).filter((v) => allowed.has(v));
    if (!values.length) continue;

    if (q.type === "multi") {
      const exclusive = new Set((q.options ?? []).filter((o) => o.exclusive).map((o) => o.value));
      // An exclusive option such as "None" cannot sit alongside others.
      const chosen = values.some((v) => exclusive.has(v)) ? [values.find((v) => exclusive.has(v))!] : values;
      out.push({ question_id: q.id, value: chosen });
    } else {
      out.push({ question_id: q.id, value: values[0] });
    }
  }
  return out;
}
