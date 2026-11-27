import type { Option, Question } from "../types.ts";

const REGIONS: Option[] = [
  { value: "india", label: "India" },
  { value: "eu", label: "EU / EEA" },
  { value: "uk", label: "United Kingdom" },
  { value: "us", label: "United States" },
  { value: "other", label: "Other" },
];

const YN: Option[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

export const LAYER_A_SECTIONS = [
  { id: "A1", title: "Entity and jurisdiction" },
  { id: "A2", title: "Regulated status" },
  { id: "A3", title: "Data characteristics" },
  { id: "A4", title: "Technical and commercial" },
];

export const LAYER_A: Question[] = [
  // A1
  {
    id: "a1_entity_name", layer: "A", section: "A1", type: "text", volatility: "static",
    text: "Legal entity name",
    feeds_rules: ["meta_entity"],
  },
  {
    id: "a1_incorporation", layer: "A", section: "A1", type: "single", volatility: "static", options: REGIONS,
    text: "Country of incorporation",
    feeds_rules: ["dpdp", "gdpr", "uk_gdpr"],
    evidence_prompt: "Certificate of incorporation",
  },
  {
    id: "a1_group_entities", layer: "A", section: "A1", type: "single", volatility: "annual", options: YN,
    text: "Are there other legal entities in the group that share systems or data with this one?",
    help: "Drives whether this is a single- or multi-entity assessment.",
    feeds_rules: ["meta_multi_entity"],
  },
  {
    id: "a1_operating_countries", layer: "A", section: "A1", type: "multi", volatility: "annual", options: REGIONS,
    text: "In which countries do you have offices, employees, or contractors?",
    feeds_rules: ["dpdp", "uk_gdpr", "glba", "hipaa"],
  },
  {
    id: "a1_customer_countries", layer: "A", section: "A1", type: "multi", volatility: "semiannual", options: REGIONS,
    text: "In which countries are your customers located?",
    feeds_rules: ["dpdp", "uk_gdpr", "glba", "hipaa"],
  },
  {
    id: "a1_eu_offering", layer: "A", section: "A1", type: "single", volatility: "semiannual", options: YN,
    text: "Do you offer goods or services to individuals in the EU/EEA or UK?",
    help: "GDPR Art. 3(2)(a). Paid or free. Signals include EU languages, currencies, shipping, or targeted marketing.",
    feeds_rules: ["gdpr", "uk_gdpr"],
    show_if: { q: "a1_customer_countries", includesAny: ["eu", "uk", "other"] },
  },
  {
    id: "a1_eu_monitoring", layer: "A", section: "A1", type: "single", volatility: "semiannual", options: YN,
    text: "Do you monitor the behaviour of individuals in the EU/EEA (analytics, tracking, profiling)?",
    help: "GDPR Art. 3(2)(b). Behavioural analytics or ad tracking on EU visitors counts even without EU customers.",
    feeds_rules: ["gdpr"],
  },
  {
    id: "a1_eu_establishment", layer: "A", section: "A1", type: "single", volatility: "annual", options: YN,
    text: "Do you have an establishment in the EU (office, branch, subsidiary, or stable arrangement)?",
    help: "GDPR Art. 3(1) vs the Art. 27 representative requirement.",
    feeds_rules: ["gdpr"],
    show_if: { any: [{ q: "a1_operating_countries", includesAny: ["eu"] }, { q: "a1_incorporation", eq: "eu" }] },
  },
  // A2
  {
    id: "a2_licences", layer: "A", section: "A2", type: "multi", volatility: "annual",
    text: "Do you hold any of the following licences or registrations?",
    options: [
      { value: "none", label: "None", exclusive: true },
      { value: "rbi_bank", label: "Bank", group: "RBI" },
      { value: "rbi_nbfc", label: "NBFC", group: "RBI" },
      { value: "rbi_pa", label: "Payment Aggregator", group: "RBI" },
      { value: "rbi_ppi", label: "PPI issuer", group: "RBI" },
      { value: "rbi_aa", label: "Account Aggregator", group: "RBI" },
      { value: "rbi_cic", label: "Credit Information Company", group: "RBI" },
      { value: "sebi_broker", label: "Broker", group: "SEBI" },
      { value: "sebi_dp", label: "Depository Participant", group: "SEBI" },
      { value: "sebi_amc", label: "AMC", group: "SEBI" },
      { value: "sebi_rta", label: "RTA", group: "SEBI" },
      { value: "sebi_ia", label: "Investment Adviser", group: "SEBI" },
      { value: "sebi_ra", label: "Research Analyst", group: "SEBI" },
      { value: "irdai_insurer", label: "Insurer", group: "IRDAI" },
      { value: "irdai_broker", label: "Insurance Broker", group: "IRDAI" },
      { value: "irdai_ca", label: "Corporate Agent", group: "IRDAI" },
      { value: "irdai_tpa", label: "TPA", group: "IRDAI" },
      { value: "ifsca", label: "IFSCA", group: "Other" },
      { value: "nhb", label: "NHB", group: "Other" },
      { value: "other", label: "Other regulator", group: "Other" },
    ],
    feeds_rules: ["rbi", "sebi", "irdai", "ifsca", "pmla"],
    evidence_prompt: "Licence / certificate of registration",
  },
  {
    id: "a2_nbfc_layer", layer: "A", section: "A2", type: "single", volatility: "annual",
    text: "Which Scale Based Regulation layer is the NBFC in?",
    options: [
      { value: "base", label: "Base" },
      { value: "middle", label: "Middle" },
      { value: "upper", label: "Upper" },
      { value: "top", label: "Top" },
    ],
    feeds_rules: ["rbi"],
    show_if: { q: "a2_licences", includesAny: ["rbi_nbfc"] },
  },
  {
    id: "a2_listed", layer: "A", section: "A2", type: "single", volatility: "annual",
    text: "Are you a listed company, or preparing to list?",
    options: [
      { value: "no", label: "No" },
      { value: "listed_us", label: "Listed in the US" },
      { value: "preparing_us", label: "Preparing to list in the US" },
      { value: "listed_india", label: "Listed in India" },
      { value: "preparing_india", label: "Preparing to list in India" },
      { value: "listed_other", label: "Listed / preparing elsewhere" },
    ],
    feeds_rules: ["sox_itgc"],
  },
  {
    id: "a2_pmla", layer: "A", section: "A2", type: "single", volatility: "annual", options: YN,
    text: "Are you a reporting entity under PMLA?",
    help: "Banks, NBFCs, payment system operators, intermediaries, insurers, VDA service providers, and some others.",
    feeds_rules: ["pmla"],
    evidence_prompt: "FIU-IND registration",
  },
  // A3
  {
    id: "a3_data_types", layer: "A", section: "A3", type: "multi", volatility: "semiannual",
    text: "Which of these do you process?",
    options: [
      { value: "card", label: "Payment card numbers (PAN/CVV)" },
      { value: "financial", label: "Bank account or financial transaction data" },
      { value: "health", label: "Health or medical data" },
      { value: "biometric", label: "Biometrics" },
      { value: "children", label: "Children's data (under 18 in India, under 16/13 in EU)" },
      { value: "gov_id", label: "Government identifiers (Aadhaar, PAN, SSN)" },
      { value: "customer_personal", label: "Other customer / end-user personal data" },
      { value: "employee_only", label: "Employee data only", exclusive: true },
    ],
    feeds_rules: ["pci_dss", "glba", "hipaa", "dpdp", "gdpr"],
  },
  {
    id: "a3_volume", layer: "A", section: "A3", type: "single", volatility: "semiannual",
    text: "Approximately how many individuals' personal data do you hold?",
    options: [
      { value: "lt_10k", label: "Fewer than 10,000" },
      { value: "10k_100k", label: "10,000 – 100,000" },
      { value: "100k_1m", label: "100,000 – 1 million" },
      { value: "1m_10m", label: "1 – 10 million" },
      { value: "gt_10m", label: "More than 10 million" },
    ],
    feeds_rules: ["dpdp", "gdpr"],
  },
  {
    id: "a3_processor_for_others", layer: "A", section: "A3", type: "single", volatility: "annual", options: YN,
    text: "Do you process personal data on behalf of another company?",
    help: "Processor (GDPR) / Data Processor (DPDP) role.",
    feeds_rules: ["dpdp", "gdpr", "pci_dss"],
  },
  {
    id: "a3_uses_processors", layer: "A", section: "A3", type: "single", volatility: "annual", options: YN,
    text: "Do other companies process personal data on your behalf?",
    help: "GDPR Art. 28 / DPDP s.8(2) contract obligations.",
    feeds_rules: ["dpdp", "gdpr"],
  },
  {
    id: "a3_transfers", layer: "A", section: "A3", type: "multi", volatility: "semiannual",
    text: "Do you transfer personal data across borders?",
    options: [
      { value: "none", label: "No cross-border transfers", exclusive: true },
      { value: "out_of_india", label: "Out of India" },
      { value: "out_of_eea", label: "Out of the EEA / UK" },
    ],
    feeds_rules: ["dpdp", "gdpr"],
  },
  // A4
  {
    id: "a4_card_acceptance", layer: "A", section: "A4", type: "single", volatility: "annual",
    text: "How do you accept card payments?",
    help: "This single answer largely determines your PCI SAQ type.",
    options: [
      { value: "none", label: "We don't accept cards" },
      { value: "redirect", label: "Fully outsourced redirect to the payment provider" },
      { value: "hosted_fields", label: "Hosted fields / payment iframe on our checkout page" },
      { value: "servers_touch", label: "Card data passes through our servers" },
      { value: "terminals", label: "Card-present terminals" },
    ],
    feeds_rules: ["pci_dss"],
  },
  {
    id: "a4_card_volume", layer: "A", section: "A4", type: "single", volatility: "quarterly",
    text: "Roughly how many card transactions per year?",
    options: [
      { value: "lt_20k", label: "Fewer than 20,000" },
      { value: "20k_1m", label: "20,000 – 1 million" },
      { value: "1m_6m", label: "1 – 6 million" },
      { value: "gt_6m", label: "More than 6 million" },
    ],
    feeds_rules: ["pci_dss"],
    show_if: { q: "a4_card_acceptance", in: ["redirect", "hosted_fields", "servers_touch", "terminals"] },
  },
  {
    id: "a4_swift", layer: "A", section: "A4", type: "single", volatility: "annual", options: YN,
    text: "Are you connected to the SWIFT network?",
    feeds_rules: ["swift_csp"],
    show_if: { q: "a2_licences", includesAny: ["rbi_bank", "rbi_nbfc", "rbi_pa", "ifsca", "other"] },
  },
  {
    id: "a4_customer_demands", layer: "A", section: "A4", type: "multi", volatility: "semiannual",
    text: "Do customers or investors ask for any of these in contracts or security questionnaires?",
    options: [
      { value: "none", label: "None yet", exclusive: true },
      { value: "iso27001", label: "ISO 27001" },
      { value: "soc2", label: "SOC 2" },
      { value: "soc1", label: "SOC 1" },
      { value: "hitrust", label: "HITRUST" },
    ],
    feeds_rules: ["iso27001", "soc2", "soc1", "hitrust"],
  },
  {
    id: "a4_eu_fin_ict", layer: "A", section: "A4", type: "single", volatility: "annual", options: YN,
    text: "Do you provide ICT services to financial entities in the EU?",
    feeds_rules: ["dora"],
    show_if: { q: "a1_customer_countries", includesAny: ["eu"] },
  },
  {
    id: "a4_certifications", layer: "A", section: "A4", type: "text", volatility: "annual",
    text: "Which certifications or attestations do you currently hold, and when do they expire?",
    help: "e.g. \"ISO 27001, expires 2027-03\". Leave blank if none.",
    feeds_rules: ["iso27001", "soc2", "soc1", "hitrust", "pci_dss"],
    evidence_prompt: "Certificates / latest reports",
  },
  {
    id: "a4_headcount", layer: "A", section: "A4", type: "single", volatility: "semiannual",
    text: "Headcount, including contractors",
    options: [
      { value: "lt_50", label: "Fewer than 50" },
      { value: "50_250", label: "50 – 250" },
      { value: "250_1000", label: "250 – 1,000" },
      { value: "gt_1000", label: "More than 1,000" },
    ],
    feeds_rules: ["gdpr", "meta_sizing"],
  },
  {
    id: "a4_infrastructure", layer: "A", section: "A4", type: "multi", volatility: "semiannual",
    text: "Where does your infrastructure run?",
    options: [
      { value: "aws", label: "AWS" },
      { value: "azure", label: "Azure" },
      { value: "gcp", label: "Google Cloud" },
      { value: "other_cloud", label: "Other cloud" },
      { value: "on_prem", label: "On-premises / own data centre" },
    ],
    feeds_rules: ["meta_infrastructure"],
  },
  {
    id: "a4_infra_regions", layer: "A", section: "A4", type: "multi", volatility: "semiannual", options: REGIONS,
    text: "In which regions is personal data hosted?",
    feeds_rules: ["gdpr", "dpdp"],
  },
];

export const LAYER_A_BY_ID = Object.fromEntries(LAYER_A.map((q) => [q.id, q]));
