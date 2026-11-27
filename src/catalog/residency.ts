/**
 * Data residency and transfer rules, as data. The engine in src/engine/residency.ts applies them.
 *
 * Every rule states its instrument so an output can be traced back to a source. Rules that depend on
 * lists which change (adequacy decisions, DPDP notifications) read from src/catalog/countries.ts,
 * which carries the date those lists were last verified.
 */

export interface LocalisationRule {
  id: string;
  regime: string;
  /** Applies when data of these categories originates in this country. */
  origin: string;
  data_categories: string[];
  /** Entity characteristics that switch the rule on, matched against the organisation profile. */
  applies_when?: { licences?: string[] };
  requirement: string;
  outcome_when_leaving: "restricted" | "prohibited" | "allowed_with_safeguards";
  citation: string;
  note?: string;
}

/**
 * Indian sectoral localisation. These sit on top of DPDP s.16 rather than replacing it: DPDP permits
 * transfers except where restricted, while these require the data to stay in (or return to) India.
 */
export const LOCALISATION_RULES: LocalisationRule[] = [
  {
    id: "rbi_payment_data",
    regime: "RBI payment system data localisation",
    origin: "IN",
    // Payment *transaction* data, not every financial record a lender holds.
    data_categories: ["payment_card", "payment_transaction"],
    applies_when: { licences: ["rbi_bank", "rbi_nbfc", "rbi_pa", "rbi_ppi"] },
    requirement: "End-to-end payment transaction data must be stored only in India. Data on a foreign leg of a transaction may be processed abroad but must be brought back to India and deleted from foreign systems within the period the RBI allows.",
    outcome_when_leaving: "restricted",
    citation: "RBI circular on Storage of Payment System Data (2018) and subsequent FAQs",
    note: "Applies to payment system participants. Confirm whether this activity carries payment transaction data as opposed to ordinary customer records.",
  },
  {
    id: "cert_in_logs",
    regime: "CERT-In directions",
    origin: "IN",
    data_categories: ["system_logs"],
    requirement: "ICT system logs must be maintained within Indian jurisdiction for 180 days.",
    outcome_when_leaving: "restricted",
    citation: "CERT-In Directions (April 2022), direction 5",
    note: "Logs may additionally be kept elsewhere; the obligation is that a copy remains in India.",
  },
  {
    id: "irdai_records",
    regime: "IRDAI record keeping",
    origin: "IN",
    data_categories: ["insurance_policy", "health"],
    applies_when: { licences: ["irdai_insurer", "irdai_broker", "irdai_ca", "irdai_tpa"] },
    requirement: "Records of policies and claims of Indian policyholders are expected to be held in data centres located in India.",
    outcome_when_leaving: "restricted",
    citation: "IRDAI (Maintenance of Insurance Records) Regulations",
  },
  {
    id: "sebi_records",
    regime: "SEBI record keeping",
    origin: "IN",
    data_categories: ["financial", "payment_transaction"],
    applies_when: { licences: ["sebi_broker", "sebi_dp", "sebi_amc", "sebi_rta", "sebi_ia", "sebi_ra"] },
    requirement: "Books, records and documents relating to the Indian securities business are expected to be maintained in India.",
    outcome_when_leaving: "restricted",
    citation: "SEBI intermediary record-keeping requirements and CSCRF",
  },
];

/** Mechanisms the engine can ask for, with the wording used in exports. */
export const MECHANISMS: Record<string, string> = {
  adequacy: "Adequacy decision",
  sccs: "EU Standard Contractual Clauses (2021/914) plus a transfer impact assessment",
  uk_idta: "UK IDTA, or the UK Addendum to the EU SCCs, plus a transfer risk assessment",
  bcrs: "Binding Corporate Rules",
  derogation: "An Art. 49 derogation, which must be occasional and non-repetitive",
  dpa: "A written processing contract (GDPR Art. 28 / DPDP s.8(2))",
  localisation: "Storage within the origin country, with any foreign copy deleted after processing",
};
