import type { Requirement } from "../../types.ts";

export type Saq = "A" | "A-EP" | "B" | "B-IP" | "C" | "C-VT" | "P2PE" | "D" | "D-SP";
export type Coverage = "full" | "partial" | "none";

export interface PciRequirement extends Requirement {
  /** Indicative coverage of this principal requirement per SAQ; always confirm against the published SAQ. */
  saq: Record<Saq, Coverage>;
  approx_sub_requirements: number;
}

const r = (ref: string, title: string, subs: number, saq: Partial<Record<Saq, Coverage>>): PciRequirement => ({
  framework_id: "pci_dss", ref, title, category: "PCI DSS principal requirement",
  tier: "justification_required", base: "conditional_active", approx_sub_requirements: subs,
  saq: { A: "none", "A-EP": "none", B: "none", "B-IP": "none", C: "none", "C-VT": "none", P2PE: "none", D: "full", "D-SP": "full", ...saq },
});

export const PCI: PciRequirement[] = [
  r("1", "Install and maintain network security controls", 30, { "A-EP": "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("2", "Apply secure configurations to all system components", 13, { A: "partial", "A-EP": "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("3", "Protect stored account data", 38, { A: "partial", "A-EP": "partial", B: "partial", "B-IP": "partial", C: "partial", "C-VT": "partial", P2PE: "partial" }),
  r("4", "Protect cardholder data with strong cryptography during transmission", 6, { "A-EP": "partial", B: "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("5", "Protect all systems and networks from malicious software", 14, { "A-EP": "partial", C: "partial", "C-VT": "partial" }),
  r("6", "Develop and maintain secure systems and software", 26, { A: "partial", "A-EP": "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("7", "Restrict access to system components and cardholder data by business need to know", 12, { "A-EP": "partial", B: "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("8", "Identify users and authenticate access to system components", 40, { A: "partial", "A-EP": "partial", "B-IP": "partial", C: "partial", "C-VT": "partial" }),
  r("9", "Restrict physical access to cardholder data", 26, { A: "partial", "A-EP": "partial", B: "partial", "B-IP": "partial", C: "partial", "C-VT": "partial", P2PE: "partial" }),
  r("10", "Log and monitor all access to system components and cardholder data", 32, { "A-EP": "partial", C: "partial" }),
  r("11", "Test security of systems and networks regularly", 30, { A: "partial", "A-EP": "partial", "B-IP": "partial", C: "partial" }),
  r("12", "Support information security with organizational policies and programs", 50, { A: "partial", "A-EP": "partial", B: "partial", "B-IP": "partial", C: "partial", "C-VT": "partial", P2PE: "partial" }),
];

/** Approximate total requirement counts per SAQ, for showing the scoping delta. */
export const SAQ_APPROX_COUNT: Record<Saq, number> = {
  A: 30, "A-EP": 140, B: 45, "B-IP": 80, C: 160, "C-VT": 80, P2PE: 35, D: 250, "D-SP": 300,
};
