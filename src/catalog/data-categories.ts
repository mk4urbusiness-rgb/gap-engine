/** Shared vocabulary: the scanner emits detector ids, the ROPA speaks in data categories, and this maps between them. */

export type Sensitivity = "normal" | "sensitive" | "special";

export interface DataCategory {
  id: string;
  label: string;
  sensitivity: Sensitivity;
  /** Scanner detector ids that indicate this category. */
  detectors: string[];
  note?: string;
}

export const DATA_CATEGORIES: DataCategory[] = [
  { id: "identity", label: "Identity data (name, date of birth)", sensitivity: "normal", detectors: ["name", "dob"] },
  { id: "contact", label: "Contact data (email, phone, address)", sensitivity: "normal", detectors: ["email", "mobile_in", "phone", "address"] },
  { id: "government_id", label: "Government identifiers (Aadhaar, PAN, passport, SSN)", sensitivity: "sensitive", detectors: ["aadhaar", "pan_in", "passport_in", "ssn", "gstin"], note: "Aadhaar carries specific handling duties under the Aadhaar Act and DPDP." },
  { id: "financial", label: "Financial data (bank account, IFSC, transactions)", sensitivity: "sensitive", detectors: ["account_no", "ifsc", "iban"] },
  { id: "payment_card", label: "Payment card data", sensitivity: "sensitive", detectors: ["card"], note: "Brings PCI DSS scope with it." },
  { id: "payment_transaction", label: "Payment transaction data (payment system messages, settlement)", sensitivity: "sensitive", detectors: [], note: "What RBI's payment system data localisation is about — distinct from ordinary customer financial records." },
  { id: "health", label: "Health or medical data", sensitivity: "special", detectors: ["health_term"] },
  { id: "biometric", label: "Biometric data", sensitivity: "special", detectors: ["biometric_term"] },
  { id: "credentials", label: "Credentials and secrets", sensitivity: "sensitive", detectors: ["password_term", "api_key"] },
  { id: "location", label: "Location data", sensitivity: "sensitive", detectors: ["geo"] },
  { id: "behavioural", label: "Behavioural and usage data", sensitivity: "normal", detectors: ["ip", "device_id"] },
  { id: "employment", label: "Employment data (role, salary, performance)", sensitivity: "sensitive", detectors: ["salary_term", "employee_id"] },
  { id: "insurance_policy", label: "Insurance policy and claims records", sensitivity: "sensitive", detectors: [], note: "What IRDAI record-keeping localisation is about." },
  { id: "system_logs", label: "ICT system and access logs", sensitivity: "normal", detectors: [], note: "What the CERT-In 180-day log retention direction is about." },
  { id: "education", label: "Education and qualifications", sensitivity: "normal", detectors: [] },
  { id: "communications", label: "Communications content", sensitivity: "sensitive", detectors: [] },
  { id: "criminal", label: "Criminal offence data", sensitivity: "special", detectors: [] },
];

export const CATEGORY_BY_ID = Object.fromEntries(DATA_CATEGORIES.map((c) => [c.id, c]));

const DETECTOR_TO_CATEGORY: Record<string, string> = Object.fromEntries(
  DATA_CATEGORIES.flatMap((c) => c.detectors.map((d) => [d, c.id])),
);

export function categoriesForDetectors(detectors: string[]): string[] {
  return [...new Set(detectors.map((d) => DETECTOR_TO_CATEGORY[d]).filter(Boolean))];
}

export function highestSensitivity(categories: string[]): Sensitivity {
  const order: Sensitivity[] = ["normal", "sensitive", "special"];
  return categories.reduce<Sensitivity>((worst, id) => {
    const s = CATEGORY_BY_ID[id]?.sensitivity ?? "normal";
    return order.indexOf(s) > order.indexOf(worst) ? s : worst;
  }, "normal");
}

/** Categories that make a cross-border transfer or a DPIA materially more sensitive. */
export const SPECIAL_CATEGORY_IDS = DATA_CATEGORIES.filter((c) => c.sensitivity === "special").map((c) => c.id);
