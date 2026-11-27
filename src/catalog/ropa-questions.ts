import type { Option, Question } from "../types.ts";
import { COUNTRIES } from "./countries.ts";
import { DATA_CATEGORIES } from "./data-categories.ts";

/** Bump when the template changes; each activity records the version it was completed against. */
export const ROPA_TEMPLATE_VERSION = "1.0.0";

export const ROPA_SECTIONS = [
  { id: "identification", title: "Identification" },
  { id: "purpose", title: "Purpose and lawful basis" },
  { id: "data", title: "Data and data subjects" },
  { id: "recipients", title: "Recipients" },
  { id: "transfers", title: "Cross-border transfers" },
  { id: "retention", title: "Retention" },
  { id: "security", title: "Security measures" },
];

const YN: Option[] = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];
const COUNTRY_OPTIONS: Option[] = COUNTRIES.map((c) => ({ value: c.code, label: c.name }));

const q = (
  id: string,
  section: string,
  text: string,
  rest: Partial<Question> & Pick<Question, "type">,
): Question => ({
  id, layer: "ROPA", section, text, feeds_rules: [], volatility: "annual", ...rest,
});

export const ROPA_QUESTIONS: Question[] = [
  // Identification
  q("ropa_name", "identification", "What is this processing activity called?", {
    type: "text", maps_to: "name", required_for: ["controller", "processor", "joint_controller"],
    help: "A name the business recognises, e.g. \"Payroll administration\" or \"Customer support ticketing\".",
  }),
  // Options are replaced per organisation with its own sub-departments (see questionsFor).
  q("ropa_department", "identification", "Which department owns it?", {
    type: "single", maps_to: "department", required_for: ["controller", "processor", "joint_controller"],
    options: ["Human Resources", "Finance", "Sales", "Marketing", "Operations", "IT", "Legal & Compliance", "Customer Support", "Procurement", "Other"]
      .map((d) => ({ value: d.toLowerCase().replace(/[^a-z]+/g, "_"), label: d })),
  }),
  q("ropa_record_type", "identification", "What is your role for this activity?", {
    type: "single", maps_to: "record_type", required_for: ["controller", "processor", "joint_controller"],
    help: "Controller decides why and how. Processor acts on another organisation's instructions.",
    options: [
      { value: "controller", label: "Controller — we decide the purpose and means" },
      { value: "processor", label: "Processor — we act on a customer's instructions" },
      { value: "joint_controller", label: "Joint controller — decided jointly with another organisation" },
      { value: "unknown", label: "I don't know — the privacy team will confirm" },
    ],
  }),
  q("ropa_controller_name", "identification", "Which controllers do you carry out this processing for?", {
    type: "text", maps_to: "controller_name", required_for: ["processor"],
    help: "GDPR Art. 30(2) requires each controller to be named, with contact details.",
    show_if: { q: "ropa_record_type", in: ["processor", "joint_controller"] },
  }),
  q("ropa_description", "identification", "Describe the processing in a few sentences", {
    type: "text", maps_to: "description",
  }),

  // Purpose and lawful basis
  q("ropa_purpose", "purpose", "What is the purpose of the processing?", {
    type: "text", maps_to: "purpose", required_for: ["controller", "joint_controller"],
    help: "Why the data is processed, not how. \"To pay salaries and meet statutory payroll reporting\" rather than \"stored in the HR system\".",
  }),
  q("ropa_purpose_category", "purpose", "Which categories does that purpose fall into?", {
    type: "multi", maps_to: "purpose_category",
    options: [
      { value: "service_delivery", label: "Delivering our product or service" },
      { value: "hr_admin", label: "HR administration" },
      { value: "payroll", label: "Payroll and benefits" },
      { value: "marketing", label: "Marketing and communications" },
      { value: "analytics", label: "Analytics and product improvement" },
      { value: "fraud_prevention", label: "Fraud prevention" },
      { value: "kyc_aml", label: "KYC / AML obligations" },
      { value: "legal_compliance", label: "Legal and regulatory compliance" },
      { value: "security", label: "Information security" },
      { value: "support", label: "Customer support" },
    ],
  }),
  q("ropa_lawful_basis", "purpose", "Which GDPR lawful basis or bases apply?", {
    type: "multi", maps_to: "lawful_basis", required_for: ["controller", "joint_controller"],
    options: [
      { value: "consent", label: "Consent (Art. 6(1)(a))" },
      { value: "contract", label: "Contract (Art. 6(1)(b))" },
      { value: "legal_obligation", label: "Legal obligation (Art. 6(1)(c))" },
      { value: "vital_interests", label: "Vital interests (Art. 6(1)(d))" },
      { value: "public_task", label: "Public task (Art. 6(1)(e))" },
      { value: "legitimate_interests", label: "Legitimate interests (Art. 6(1)(f))" },
      { value: "not_applicable", label: "Not applicable — no EU/UK personal data", exclusive: true },
    ],
  }),
  q("ropa_lia_ref", "purpose", "Where is the legitimate interests assessment recorded?", {
    type: "text", maps_to: "lia_reference",
    show_if: { q: "ropa_lawful_basis", includesAny: ["legitimate_interests"] },
  }),
  q("ropa_special_condition", "purpose", "Which Art. 9 condition covers the special category data?", {
    type: "text", maps_to: "special_category_condition",
    help: "e.g. explicit consent, employment and social security law, or establishment of legal claims.",
    show_if: { q: "ropa_special_categories", includesAny: ["health", "biometric", "criminal"] },
  }),
  q("ropa_dpdp_basis", "purpose", "Under DPDP, do you rely on consent or a legitimate use?", {
    type: "multi", maps_to: "dpdp_basis",
    options: [
      { value: "consent", label: "Consent (s.6)" },
      { value: "legitimate_use", label: "Legitimate use (s.7)" },
      { value: "not_applicable", label: "Not applicable — no Indian personal data", exclusive: true },
    ],
  }),
  q("ropa_consent_withdrawal", "purpose", "How can a person withdraw consent, and what happens when they do?", {
    type: "text", maps_to: "consent_withdrawal",
    help: "Withdrawal must be as easy as giving consent. Say what stops and what is erased.",
    show_if: { any: [{ q: "ropa_lawful_basis", includesAny: ["consent"] }, { q: "ropa_dpdp_basis", includesAny: ["consent"] }] },
  }),

  // Data and data subjects
  q("ropa_data_subjects", "data", "Whose personal data is processed?", {
    type: "multi", maps_to: "data_subject_categories", required_for: ["controller", "joint_controller"],
    options: [
      { value: "customers", label: "Customers" },
      { value: "prospects", label: "Prospects and leads" },
      { value: "end_users", label: "Our customers' end users" },
      { value: "employees", label: "Employees" },
      { value: "contractors", label: "Contractors" },
      { value: "applicants", label: "Job applicants" },
      { value: "dependants", label: "Employee dependants" },
      { value: "vendor_contacts", label: "Vendor and partner contacts" },
      { value: "website_visitors", label: "Website visitors" },
      { value: "children", label: "Children" },
    ],
  }),
  q("ropa_data_categories", "data", "Which categories of personal data are processed?", {
    type: "multi", maps_to: "data_categories", required_for: ["controller", "processor", "joint_controller"],
    options: DATA_CATEGORIES.map((c) => ({ value: c.id, label: c.label })),
  }),
  q("ropa_special_categories", "data", "Any special category or otherwise sensitive data?", {
    type: "multi", maps_to: "special_categories",
    options: [
      { value: "none", label: "None", exclusive: true },
      { value: "health", label: "Health" },
      { value: "biometric", label: "Biometric (used for identification)" },
      { value: "racial_ethnic", label: "Racial or ethnic origin" },
      { value: "political", label: "Political opinions" },
      { value: "religious", label: "Religious or philosophical beliefs" },
      { value: "trade_union", label: "Trade union membership" },
      { value: "sex_life", label: "Sex life or sexual orientation" },
      { value: "criminal", label: "Criminal offences or convictions" },
    ],
  }),
  q("ropa_children", "data", "Is any of it children's data?", {
    type: "single", options: YN, maps_to: "children_data",
    help: "Under 18 in India (DPDP s.9), under 16 or 13 depending on the member state in the EU.",
  }),
  q("ropa_volume", "data", "Roughly how many individuals does this activity cover?", {
    type: "single", maps_to: "volume_band", volatility: "semiannual",
    options: [
      { value: "lt_1k", label: "Fewer than 1,000" },
      { value: "1k_10k", label: "1,000 – 10,000" },
      { value: "10k_100k", label: "10,000 – 100,000" },
      { value: "100k_1m", label: "100,000 – 1 million" },
      { value: "gt_1m", label: "More than 1 million" },
    ],
  }),
  q("ropa_sources", "data", "Where does the data come from?", {
    type: "multi", maps_to: "sources",
    options: [
      { value: "directly_from_subject", label: "Directly from the individual" },
      { value: "generated_by_us", label: "Generated by our systems" },
      { value: "another_controller", label: "From another controller (e.g. our customer)" },
      { value: "third_party", label: "From a third-party provider (e.g. a bureau)" },
      { value: "public_source", label: "Public sources" },
    ],
  }),
  q("ropa_frequency", "data", "How often does the processing happen?", {
    type: "single", maps_to: "frequency", volatility: "semiannual",
    options: [
      { value: "continuous", label: "Continuous / real time" },
      { value: "daily", label: "Daily" },
      { value: "weekly", label: "Weekly" },
      { value: "monthly", label: "Monthly" },
      { value: "quarterly", label: "Quarterly" },
      { value: "annual", label: "Annually" },
      { value: "ad_hoc", label: "Ad hoc" },
    ],
  }),
  q("ropa_automated_decisions", "data", "Are there solely automated decisions with legal or similar effects?", {
    type: "single", options: YN, maps_to: "automated_decisions",
    help: "Drives GDPR Art. 22 safeguards and often a DPIA.",
  }),

  // Recipients
  q("ropa_recipient_categories", "recipients", "Who receives the data?", {
    type: "multi", maps_to: "recipient_categories", required_for: ["controller", "joint_controller"],
    options: [
      { value: "internal_only", label: "Internal teams only", exclusive: true },
      { value: "processors", label: "Processors / service providers" },
      { value: "sub_processors", label: "Sub-processors" },
      { value: "joint_controllers", label: "Joint controllers" },
      { value: "group_companies", label: "Group companies" },
      { value: "regulators", label: "Regulators" },
      { value: "law_enforcement", label: "Law enforcement" },
      { value: "auditors", label: "Auditors" },
      { value: "banks_insurers", label: "Banks or insurers" },
      { value: "credit_bureaus", label: "Credit bureaus" },
    ],
  }),
  q("ropa_internal_recipients", "recipients", "Which internal teams or roles can access the data?", {
    type: "text", maps_to: "internal_recipients",
  }),
  q("ropa_processors_note", "recipients", "Name the processors and what each one does", {
    type: "text", maps_to: "processors_note",
    help: "Link them as third parties too, so their country feeds the transfer analysis.",
    show_if: { q: "ropa_recipient_categories", includesAny: ["processors", "sub_processors"] },
  }),

  // Transfers
  q("ropa_cross_border", "transfers", "Does the data leave its country of origin?", {
    type: "single", options: YN, maps_to: "cross_border", volatility: "semiannual",
    help: "Includes remote access from another country, and cloud storage in another region.",
  }),
  q("ropa_destinations", "transfers", "Which countries does it go to?", {
    type: "multi", maps_to: "destination_countries", options: COUNTRY_OPTIONS,
    show_if: { q: "ropa_cross_border", eq: "yes" },
  }),
  q("ropa_transfer_mechanism", "transfers", "What makes each transfer lawful?", {
    type: "multi", maps_to: "transfer_mechanism",
    options: [
      { value: "adequacy", label: "Adequacy decision" },
      { value: "sccs", label: "EU Standard Contractual Clauses" },
      { value: "uk_idta", label: "UK IDTA or Addendum" },
      { value: "bcrs", label: "Binding Corporate Rules" },
      { value: "derogation", label: "A derogation (Art. 49)" },
      { value: "none_yet", label: "Nothing in place yet", exclusive: true },
    ],
    show_if: { q: "ropa_cross_border", eq: "yes" },
  }),

  // Retention
  q("ropa_retention_period", "retention", "How long is the data kept?", {
    type: "text", maps_to: "retention_period", required_for: ["controller", "joint_controller"],
    help: "A period, not \"as long as necessary\". e.g. \"8 years after the loan closes\".",
  }),
  q("ropa_retention_trigger", "retention", "When does the retention clock start?", {
    type: "single", maps_to: "retention_trigger",
    options: [
      { value: "from_collection", label: "From collection" },
      { value: "from_last_interaction", label: "From the last interaction" },
      { value: "from_contract_end", label: "From the end of the contract" },
      { value: "from_transaction", label: "From the transaction" },
      { value: "statutory", label: "A statutory period applies" },
    ],
  }),
  q("ropa_retention_justification", "retention", "What justifies that period?", {
    type: "text", maps_to: "retention_justification",
    help: "Cite the statute or business reason, e.g. PMLA five-year record keeping, or Companies Act requirements.",
  }),
  q("ropa_deletion_method", "retention", "How is the data deleted or anonymised at the end?", {
    type: "text", maps_to: "deletion_method",
    help: "Include backups — deletion that leaves data in backups for years is worth stating honestly.",
  }),

  // Security
  q("ropa_security_measures", "security", "Which technical and organisational measures protect it?", {
    type: "multi", maps_to: "security_measures", required_for: ["controller", "processor", "joint_controller"],
    options: [
      { value: "encryption_at_rest", label: "Encryption at rest" },
      { value: "encryption_in_transit", label: "Encryption in transit" },
      { value: "access_control", label: "Role-based access control" },
      { value: "mfa", label: "Multi-factor authentication" },
      { value: "pseudonymisation", label: "Pseudonymisation" },
      { value: "masking", label: "Masking / tokenisation" },
      { value: "backup", label: "Backup and recovery" },
      { value: "logging", label: "Logging and monitoring" },
      { value: "dlp", label: "Data loss prevention" },
      { value: "training", label: "Staff training" },
      { value: "nda", label: "Confidentiality agreements" },
    ],
  }),
  q("ropa_systems_note", "security", "Which systems hold the data?", {
    type: "text", maps_to: "systems_note",
    help: "Link them as assets as well — that is what the data flow map is built from.",
  }),
  q("ropa_dpia", "security", "What is the DPIA position for this activity?", {
    type: "single", maps_to: "dpia_status",
    options: [
      { value: "not_required", label: "Screened, not required" },
      { value: "required_not_done", label: "Required, not done yet" },
      { value: "in_progress", label: "In progress" },
      { value: "completed", label: "Completed" },
      { value: "not_screened", label: "Not screened yet" },
    ],
  }),
];

export const ROPA_BY_ID = Object.fromEntries(ROPA_QUESTIONS.map((x) => [x.id, x]));
