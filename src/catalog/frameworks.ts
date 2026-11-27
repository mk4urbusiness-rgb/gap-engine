import type { Framework } from "../types.ts";

export const FRAMEWORKS: Framework[] = [
  { id: "gdpr", name: "EU GDPR", version: "2016/679", driver: "legal", legal_applicability: true, has_catalog: true },
  { id: "uk_gdpr", name: "UK GDPR / DPA 2018", version: "2018", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "dpdp", name: "India DPDP Act", version: "2023 (Rules 2025)", driver: "legal", legal_applicability: true, has_catalog: true },
  { id: "pci_dss", name: "PCI DSS", version: "4.0.1", driver: "contractual", legal_applicability: false, has_catalog: true },
  { id: "rbi", name: "RBI regulatory directions", version: "current", driver: "regulatory", legal_applicability: true, has_catalog: false },
  { id: "sebi", name: "SEBI CSCRF", version: "2024", driver: "regulatory", legal_applicability: true, has_catalog: false },
  { id: "irdai", name: "IRDAI Information & Cyber Security Guidelines", version: "2023", driver: "regulatory", legal_applicability: true, has_catalog: false },
  { id: "ifsca", name: "IFSCA / NHB directions", version: "current", driver: "regulatory", legal_applicability: true, has_catalog: false },
  { id: "pmla", name: "PMLA 2002 (reporting entity obligations)", version: "2002 as amended", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "sox_itgc", name: "SOX ITGC", version: "2002", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "glba", name: "GLBA Safeguards Rule", version: "2023", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "hipaa", name: "HIPAA Security & Privacy Rules", version: "current", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "swift_csp", name: "SWIFT CSP / CSCF", version: "2026", driver: "contractual", legal_applicability: false, has_catalog: false },
  { id: "dora", name: "EU DORA", version: "2022/2554", driver: "legal", legal_applicability: true, has_catalog: false },
  { id: "iso27001", name: "ISO/IEC 27001", version: "2022", driver: "contractual", legal_applicability: false, has_catalog: true },
  { id: "soc2", name: "SOC 2", version: "TSC 2017 (rev. 2022)", driver: "contractual", legal_applicability: false, has_catalog: true },
  { id: "soc1", name: "SOC 1 (SSAE 18)", version: "SSAE 18", driver: "contractual", legal_applicability: false, has_catalog: false },
  { id: "hitrust", name: "HITRUST CSF", version: "11", driver: "contractual", legal_applicability: false, has_catalog: false },
];

export const FRAMEWORK_BY_ID = Object.fromEntries(FRAMEWORKS.map((f) => [f.id, f]));

export const LEGAL_DISCLAIMER =
  "Assessment based on the information provided; confirm with counsel before relying on it.";
