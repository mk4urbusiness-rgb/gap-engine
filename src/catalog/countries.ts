/**
 * Country reference data for the residency engine.
 *
 * Adequacy decisions and localisation rules change. Every list here carries the date it was last
 * verified, and the engine surfaces that date so a stale list is visible rather than silently trusted.
 */

export const SOURCES_LAST_VERIFIED = "2026-09-01";

export interface Country {
  code: string;
  name: string;
  eea: boolean;
}

export const COUNTRIES: Country[] = [
  { code: "IN", name: "India", eea: false },
  { code: "GB", name: "United Kingdom", eea: false },
  { code: "US", name: "United States", eea: false },
  { code: "DE", name: "Germany", eea: true },
  { code: "NL", name: "Netherlands", eea: true },
  { code: "FR", name: "France", eea: true },
  { code: "IE", name: "Ireland", eea: true },
  { code: "ES", name: "Spain", eea: true },
  { code: "IT", name: "Italy", eea: true },
  { code: "PL", name: "Poland", eea: true },
  { code: "SE", name: "Sweden", eea: true },
  { code: "NO", name: "Norway", eea: true },
  { code: "IS", name: "Iceland", eea: true },
  { code: "LI", name: "Liechtenstein", eea: true },
  { code: "CH", name: "Switzerland", eea: false },
  { code: "SG", name: "Singapore", eea: false },
  { code: "AE", name: "United Arab Emirates", eea: false },
  { code: "SA", name: "Saudi Arabia", eea: false },
  { code: "QA", name: "Qatar", eea: false },
  { code: "AU", name: "Australia", eea: false },
  { code: "CA", name: "Canada", eea: false },
  { code: "JP", name: "Japan", eea: false },
  { code: "KR", name: "South Korea", eea: false },
  { code: "NZ", name: "New Zealand", eea: false },
  { code: "IL", name: "Israel", eea: false },
  { code: "BR", name: "Brazil", eea: false },
  { code: "ZA", name: "South Africa", eea: false },
  { code: "CN", name: "China", eea: false },
  { code: "HK", name: "Hong Kong", eea: false },
  { code: "MY", name: "Malaysia", eea: false },
  { code: "PH", name: "Philippines", eea: false },
  { code: "OTHER", name: "Other / not listed", eea: false },
];

export const COUNTRY_BY_CODE = Object.fromEntries(COUNTRIES.map((c) => [c.code, c]));
export const countryName = (code: string) => COUNTRY_BY_CODE[code]?.name ?? code;
export const isEea = (code: string) => COUNTRY_BY_CODE[code]?.eea ?? false;

/** EU adequacy decisions under GDPR Art. 45. Partial decisions are flagged so the engine can require review. */
export const EU_ADEQUACY: Record<string, { full: boolean; note?: string }> = {
  AD: { full: true },
  AR: { full: true },
  CA: { full: false, note: "Covers only organisations subject to PIPEDA (commercial activity); public sector is out." },
  FO: { full: true },
  GG: { full: true },
  IL: { full: true },
  IM: { full: true },
  JP: { full: true },
  JE: { full: true },
  NZ: { full: true },
  KR: { full: true },
  CH: { full: true },
  GB: { full: true, note: "Adequacy for the UK is time-limited and periodically renewed; confirm it is still in force." },
  UY: { full: true },
  US: { full: false, note: "Only for organisations certified under the EU–US Data Privacy Framework; verify the importer's current certification." },
};

/** UK adequacy broadly mirrors the EU list and adds the EEA itself. */
export const UK_ADEQUACY: Record<string, { full: boolean; note?: string }> = {
  ...EU_ADEQUACY,
  GB: { full: true },
};

/**
 * DPDP s.16 works by exception: transfers are permitted except to countries the Central Government
 * restricts by notification. No such notification is reflected here — modelled explicitly so the
 * absence is a visible fact rather than an assumption.
 */
export const DPDP_RESTRICTED: string[] = [];
