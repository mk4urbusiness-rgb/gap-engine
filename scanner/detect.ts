/**
 * Identifier detection. Deliberately deterministic: regular expressions plus real checksums, run
 * locally. No content ever leaves the machine, and nothing here calls a model.
 */

export interface Detector {
  id: string;
  label: string;
  pattern: RegExp;
  /** Second-stage check — a checksum or structural rule that kills most false positives. */
  validate?: (match: string) => boolean;
  /** Column or header names that indicate this identifier even when values are not sampled. */
  headers?: RegExp;
  /** Detectors whose matches are noisy on their own and need a header or keyword nearby. */
  needsContext?: boolean;
  /** Detectors so generic that only a matching column header counts as evidence. */
  needsHeader?: boolean;
}

// --- checksums ---

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** Aadhaar numbers carry a Verhoeff check digit; without it, any 12 digits would match. */
export function verhoeff(digits: string): boolean {
  if (!/^\d{12}$/.test(digits)) return false;
  let c = 0;
  const reversed = digits.split("").reverse().map(Number);
  for (let i = 0; i < reversed.length; i++) c = VERHOEFF_D[c][VERHOEFF_P[i % 8][reversed[i]]];
  return c === 0;
}

export function luhn(value: string): boolean {
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const GST_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function gstinValid(value: string): boolean {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9][Z][A-Z0-9]$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(value[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36] === value[14];
}

export function ibanValid(value: string): boolean {
  const v = value.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(v)) return false;
  const rearranged = v.slice(4) + v.slice(0, 4);
  const expanded = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of expanded) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
}

// --- detectors ---

export const DETECTORS: Detector[] = [
  {
    id: "aadhaar", label: "Aadhaar number",
    pattern: /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g,
    validate: (m) => verhoeff(m.replace(/[\s-]/g, "")),
    headers: /aadha?ar|uid(ai)?_?(no|num)?/i,
  },
  {
    id: "pan_in", label: "PAN (India)",
    pattern: /\b[A-Z]{5}\d{4}[A-Z]\b/g,
    validate: (m) => "PCHFATBLJGE".includes(m[3]),
    headers: /\bpan\b|pan_?(no|num|card)/i,
  },
  { id: "gstin", label: "GSTIN", pattern: /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/g, validate: gstinValid, headers: /gstin|gst_?no/i },
  { id: "ifsc", label: "IFSC code", pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g, headers: /ifsc/i },
  { id: "card", label: "Payment card number", pattern: /\b(?:\d[ -]?){13,19}\b/g, validate: luhn, headers: /card_?(no|num|number)|pan\b|credit_?card/i },
  { id: "iban", label: "IBAN", pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g, validate: ibanValid, headers: /iban/i },
  { id: "ssn", label: "US SSN", pattern: /\b\d{3}-\d{2}-\d{4}\b/g, headers: /\bssn\b|social_?security/i },
  { id: "passport_in", label: "Passport number (India)", pattern: /\b[A-PR-WY][1-9]\d\s?\d{4}[1-9]\b/g, headers: /passport/i, needsContext: true },
  { id: "email", label: "Email address", pattern: /\b[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, headers: /e?_?mail/i },
  { id: "mobile_in", label: "Indian mobile number", pattern: /(?:\+91[\s-]?|\b)[6-9]\d{9}\b/g, headers: /mobile|phone|contact_?no|msisdn/i },
  { id: "account_no", label: "Bank account number", pattern: /\b\d{9,18}\b/g, headers: /account_?(no|num|number)|acct/i, needsHeader: true },
  { id: "dob", label: "Date of birth", pattern: /\b(?:19|20)\d{2}[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])\b|\b(?:0[1-9]|[12]\d|3[01])[-/](?:0[1-9]|1[0-2])[-/](?:19|20)\d{2}\b/g, headers: /dob|date_?of_?birth|birth_?date/i, needsContext: true },
  { id: "ip", label: "IP address", pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, headers: /\bip(_?addr(ess)?)?\b|client_?ip|remote_?addr/i },
  { id: "employee_id", label: "Employee identifier", pattern: /\b(?:EMP|STAFF)[-_]?\d{3,8}\b/gi, headers: /emp(loyee)?_?(id|no|code)/i },
  { id: "name", label: "Person name", pattern: /(?!)/g, headers: /first_?name|last_?name|full_?name|customer_?name|employee_?name|surname/i },
  { id: "address", label: "Postal address", pattern: /(?!)/g, headers: /address|addr_?line|pin_?code|postal_?code|zip/i },
  { id: "salary_term", label: "Salary or compensation", pattern: /(?!)/g, headers: /salary|ctc|gross_?pay|net_?pay|compensation/i },
  { id: "health_term", label: "Health information", pattern: /(?!)/g, headers: /diagnos|medical|health|blood_?group|disability|prescription/i },
  { id: "biometric_term", label: "Biometric data", pattern: /(?!)/g, headers: /biometric|fingerprint|face_?(id|print)|iris/i },
  { id: "password_term", label: "Credential", pattern: /(?!)/g, headers: /password|passwd|secret|api_?key|token/i },
  { id: "geo", label: "Geolocation", pattern: /(?!)/g, headers: /\blat(itude)?\b|\blong(itude)?\b|\blng\b|geo_?(loc|point)/i },
  { id: "device_id", label: "Device identifier", pattern: /(?!)/g, headers: /device_?id|imei|advertis(ing)?_?id/i },
];

export const DETECTOR_BY_ID = Object.fromEntries(DETECTORS.map((d) => [d.id, d]));

/** Keywords near a match that raise confidence for the noisier detectors. */
const CONTEXT_TERMS = /aadha?ar|pan|kyc|customer|employee|salary|account|passport|dob|birth|mobile|address|nominee/i;

export interface Match {
  detector: string;
  count: number;
  /** Masked to the last four characters. Off unless explicitly requested. */
  samples: string[];
}

export const mask = (value: string) => {
  const trimmed = value.replace(/\s|-/g, "");
  return trimmed.length <= 4 ? "X".repeat(trimmed.length) : "X".repeat(trimmed.length - 4) + trimmed.slice(-4);
};

export function scanText(text: string, opts: { samples?: boolean; headerLine?: string } = {}): Match[] {
  const out: Match[] = [];
  const contextual = CONTEXT_TERMS.test(opts.headerLine ?? "") || CONTEXT_TERMS.test(text.slice(0, 2000));

  for (const d of DETECTORS) {
    const headerHit = d.headers && opts.headerLine ? d.headers.test(opts.headerLine) : false;
    let count = 0;
    const samples: string[] = [];

    if (d.pattern.source !== "(?!)" && !(d.needsHeader && !headerHit)) {
      for (const m of text.matchAll(d.pattern)) {
        const value = m[0];
        if (d.validate && !d.validate(value.replace(/[\s-]/g, ""))) continue;
        if (d.needsContext && !headerHit && !contextual) continue;
        count++;
        if (opts.samples && samples.length < 3) samples.push(mask(value));
      }
    }
    // A header alone is evidence the column exists, even with no values sampled.
    if (!count && headerHit) count = 1;
    if (count) out.push({ detector: d.id, count, samples });
  }
  return out;
}

/** Classifies a column from its name alone, for database scans that do not sample values. */
export function detectorsForHeader(header: string): string[] {
  return DETECTORS.filter((d) => d.headers?.test(header)).map((d) => d.id);
}

/** Crude 0–1 score: validated identifiers and volume raise it, context-dependent guesses lower it. */
export function confidenceOf(matches: Match[], hasHeaderEvidence: boolean): number {
  if (!matches.length) return 0;
  const strong = matches.some((m) => ["aadhaar", "pan_in", "gstin", "card", "iban", "ssn"].includes(m.detector));
  const volume = matches.reduce((s, m) => s + m.count, 0);
  let score = strong ? 0.75 : 0.45;
  if (hasHeaderEvidence) score += 0.15;
  if (volume > 50) score += 0.1;
  return Math.min(1, Number(score.toFixed(2)));
}
