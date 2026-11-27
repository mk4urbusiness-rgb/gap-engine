import type { Option, Question } from "../types.ts";

const YN: Option[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

const q = (framework: string, id: string, rest: Omit<Question, "id" | "layer" | "framework" | "section" | "feeds_rules">): Question => ({
  id, layer: "B", framework, section: framework, feeds_rules: [], ...rest,
});

export const LAYER_B: Question[] = [
  // ISO 27001 — Annex A only; clauses 4–10 are never modulated.
  q("iso27001", "iso_dev_inhouse", {
    type: "single", options: YN, volatility: "annual",
    text: "Do you develop software in-house?",
    affects: ["A.8.4", "A.8.25", "A.8.26", "A.8.27", "A.8.28", "A.8.29", "A.8.31", "A.8.33"],
  }),
  q("iso27001", "iso_outsourcing", {
    type: "multi", volatility: "annual",
    text: "Do you outsource development or IT operations?",
    options: [
      { value: "none", label: "No", exclusive: true },
      { value: "dev", label: "Software development" },
      { value: "it_ops", label: "IT operations / managed services" },
    ],
    affects: ["A.8.30", "A.5.19", "A.5.20", "A.5.21", "A.5.22"],
  }),
  q("iso27001", "iso_physical", {
    type: "single", volatility: "annual",
    text: "What physical premises do you control?",
    options: [
      { value: "none", label: "None — fully remote" },
      { value: "coworking", label: "Shared / co-working space only" },
      { value: "office", label: "Our own office(s)" },
      { value: "datacentre", label: "Own office and server room / data centre" },
    ],
    affects: ["A.7.1", "A.7.2", "A.7.3", "A.7.4", "A.7.5", "A.7.6", "A.7.8", "A.7.11", "A.7.12", "A.7.13"],
  }),
  q("iso27001", "iso_crypto", {
    type: "single", volatility: "annual",
    text: "Do you use cryptography, and who manages the keys?",
    options: [
      { value: "none", label: "No cryptography in use" },
      { value: "provider", label: "Yes — keys managed by cloud / SaaS providers" },
      { value: "self", label: "Yes — we manage our own keys" },
    ],
    affects: ["A.8.24"],
  }),
  q("iso27001", "iso_remote", { type: "single", options: YN, volatility: "annual", text: "Do you allow remote or hybrid working?", affects: ["A.6.7"] }),
  q("iso27001", "iso_byod", { type: "single", options: YN, volatility: "annual", text: "Do you allow personal devices (BYOD) to access company data?", affects: ["A.8.1"] }),
  q("iso27001", "iso_cloud", { type: "single", options: YN, volatility: "annual", text: "Do you use cloud services (IaaS, PaaS or SaaS)?", affects: ["A.5.23", "A.5.19"] }),
  q("iso27001", "iso_hr", { type: "single", options: YN, volatility: "annual", text: "Do you have a formal HR function that performs background checks?", affects: ["A.6.1"] }),
  q("iso27001", "iso_customer_premises", { type: "single", options: YN, volatility: "annual", text: "Do staff process data on customer premises or handle customer devices?", affects: ["A.7.9"] }),
  q("iso27001", "iso_legal_register", { type: "single", options: YN, volatility: "annual", text: "Do you maintain a legal and regulatory requirements register?", affects: ["A.5.31"] }),

  // SOC 2
  q("soc2", "soc2_tsc", {
    type: "multi", volatility: "annual",
    text: "Which Trust Services Criteria beyond Security are in scope?",
    help: "Security is always included. Elect only what customer contracts actually demand — each extra category adds evidence burden.",
    options: [
      { value: "none", label: "Security only", exclusive: true },
      { value: "availability", label: "Availability" },
      { value: "confidentiality", label: "Confidentiality" },
      { value: "processing_integrity", label: "Processing Integrity" },
      { value: "privacy", label: "Privacy" },
    ],
    affects: ["A1.*", "C1.*", "PI1.*", "P*"],
  }),
  q("soc2", "soc2_contract_excerpt", {
    type: "text", volatility: "annual",
    text: "Paste what customer contracts or questionnaires actually require (optional)",
    help: "Used by the AI review to check whether the elected criteria are over- or under-scoped.",
    affects: ["soc2_tsc"],
  }),
  q("soc2", "soc2_type", {
    type: "single", volatility: "annual",
    text: "Type I or Type II report?",
    options: [{ value: "type1", label: "Type I (point in time)" }, { value: "type2", label: "Type II (operating effectiveness over a period)" }],
    affects: ["evidence_calendar"],
  }),
  q("soc2", "soc2_window", {
    type: "single", volatility: "annual",
    text: "Observation window length",
    options: [{ value: "3", label: "3 months" }, { value: "6", label: "6 months" }, { value: "12", label: "12 months" }],
    show_if: { q: "soc2_type", eq: "type2" },
    affects: ["evidence_calendar"],
  }),
  q("soc2", "soc2_window_start", {
    type: "text", volatility: "annual",
    text: "Planned observation window start date (YYYY-MM-DD)",
    show_if: { q: "soc2_type", eq: "type2" },
    affects: ["evidence_calendar"],
  }),
  q("soc2", "soc2_subservice", {
    type: "text", volatility: "annual",
    text: "Which subservice organisations are relied on (e.g. AWS, Stripe)?",
    affects: ["CC9.2", "CC6.4"],
  }),
  q("soc2", "soc2_subservice_method", {
    type: "single", volatility: "annual",
    text: "How are subservice organisations presented?",
    options: [{ value: "carve_out", label: "Carve-out" }, { value: "inclusive", label: "Inclusive" }],
    affects: ["CC9.2", "CC6.4"],
  }),

  // PCI DSS — card acceptance method comes from Layer A (a4_card_acceptance).
  q("pci_dss", "pci_iframe", {
    type: "single", volatility: "annual",
    text: "How is the hosted payment form embedded?",
    options: [
      { value: "all_iframe", label: "All payment fields are in the provider's iframe; our page scripts cannot affect them" },
      { value: "page_scripts", label: "Our page loads provider JavaScript or posts card data directly to the provider" },
      { value: "unsure", label: "Not sure" },
    ],
    show_if: { q: "a4_card_acceptance", eq: "hosted_fields" },
    affects: ["saq"],
  }),
  q("pci_dss", "pci_terminal", {
    type: "single", volatility: "annual",
    text: "What kind of card-present setup do you use?",
    options: [
      { value: "standalone_dial", label: "Standalone dial-out terminals" },
      { value: "standalone_ip", label: "Standalone IP-connected terminals" },
      { value: "virtual", label: "Virtual terminal in a browser on an isolated device" },
      { value: "pos_internet", label: "POS system connected to the internet" },
      { value: "p2pe", label: "PCI-listed P2PE solution" },
      { value: "unsure", label: "Not sure" },
    ],
    show_if: { q: "a4_card_acceptance", eq: "terminals" },
    affects: ["saq"],
  }),
  q("pci_dss", "pci_stores_pan", { type: "single", options: YN, volatility: "annual", text: "Do you store full card numbers electronically anywhere (databases, logs, spreadsheets)?", affects: ["saq"] }),
  q("pci_dss", "pci_service_provider", { type: "single", options: YN, volatility: "annual", text: "Do you store, process, or transmit card data on behalf of other businesses?", affects: ["saq"] }),

  // DPDP
  q("dpdp", "dpdp_role", {
    type: "single", volatility: "annual",
    text: "What is your role for most personal data?",
    options: [
      { value: "fiduciary", label: "Data Fiduciary (we decide purpose and means)" },
      { value: "processor", label: "Data Processor only (we process for others)" },
      { value: "both", label: "Both" },
    ],
    affects: ["s.4", "s.5", "s.6", "s.7", "s.8(1)", "s.8(3)", "s.8(7)", "s.8(9)", "s.8(10)", "s.11", "s.12", "s.13", "s.14"],
  }),
  q("dpdp", "dpdp_basis", {
    type: "multi", volatility: "annual",
    text: "Do you rely on consent, legitimate uses under s.7, or both?",
    options: [{ value: "consent", label: "Consent" }, { value: "legitimate_use", label: "Legitimate uses (s.7)" }],
    affects: ["s.5", "s.6", "s.7"],
  }),
  q("dpdp", "dpdp_consent_manager", {
    type: "single", options: YN, volatility: "annual",
    text: "Do you use a registered Consent Manager?",
    show_if: { q: "dpdp_basis", includesAny: ["consent"] },
    affects: ["s.6(7)"],
  }),
  q("dpdp", "dpdp_sdf", {
    type: "single", volatility: "semiannual",
    text: "Have you been notified as a Significant Data Fiduciary?",
    options: [
      { value: "notified", label: "Yes, notified" },
      { value: "likely", label: "Not notified, but volume or sensitivity suggests we may be" },
      { value: "no", label: "No" },
    ],
    affects: ["s.10(2)(a)", "s.10(2)(b)", "s.10(2)(c)"],
  }),

  // GDPR
  q("gdpr", "gdpr_role", {
    type: "single", volatility: "annual",
    text: "What is your GDPR role for most EU personal data?",
    options: [
      { value: "controller", label: "Controller" },
      { value: "processor", label: "Processor only" },
      { value: "both", label: "Both" },
    ],
    affects: ["Art. 28–29 (processor)", "Art. 5", "Art. 6", "Art. 12–14", "Art. 15–20", "Art. 21", "Art. 35"],
  }),
  q("gdpr", "gdpr_bases", {
    type: "multi", volatility: "annual",
    text: "Which lawful bases do you rely on?",
    options: [
      { value: "consent", label: "Consent" },
      { value: "contract", label: "Contract" },
      { value: "legal_obligation", label: "Legal obligation" },
      { value: "legitimate_interests", label: "Legitimate interests" },
      { value: "other", label: "Vital interests / public task" },
    ],
    affects: ["Art. 7"],
  }),
  q("gdpr", "gdpr_automated", { type: "single", options: YN, volatility: "annual", text: "Do you make solely automated decisions with legal or similarly significant effects on individuals?", affects: ["Art. 22"] }),
  q("gdpr", "gdpr_high_risk", {
    type: "multi", volatility: "annual",
    text: "Does any processing involve the following?",
    options: [
      { value: "none", label: "None of these", exclusive: true },
      { value: "large_scale_special", label: "Large-scale special category data" },
      { value: "systematic_monitoring", label: "Large-scale systematic monitoring of individuals" },
      { value: "new_tech", label: "Innovative technology (e.g. AI) with significant effects" },
    ],
    affects: ["Art. 35", "Art. 37–39"],
  }),
];

export const LAYER_B_BY_ID = Object.fromEntries(LAYER_B.map((x) => [x.id, x]));
