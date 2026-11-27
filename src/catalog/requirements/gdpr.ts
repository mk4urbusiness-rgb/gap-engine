import type { Requirement } from "../../types.ts";

const req = (
  ref: string, title: string, category: string,
  base: Requirement["base"] = "mandatory", tier: Requirement["tier"] = "locked",
): Requirement => ({ framework_id: "gdpr", ref, title, category, base, tier });

export const GDPR: Requirement[] = [
  req("Art. 5", "Principles: lawfulness, purpose limitation, minimisation, accuracy, storage limitation, integrity, accountability", "Principles"),
  req("Art. 6", "Identify and document a lawful basis for each processing purpose", "Principles"),
  req("Art. 7", "Conditions for valid, demonstrable, withdrawable consent", "Principles", "conditional_active"),
  req("Art. 8", "Parental consent for information society services offered to children", "Principles", "conditional_active"),
  req("Art. 9", "Conditions for processing special category data", "Principles", "conditional_active"),
  req("Art. 12–14", "Transparent information and privacy notices", "Data subject rights"),
  req("Art. 15–20", "Access, rectification, erasure, restriction and portability rights", "Data subject rights"),
  req("Art. 21", "Right to object, including to direct marketing", "Data subject rights"),
  req("Art. 22", "Safeguards for solely automated decisions with legal or similar effects", "Data subject rights", "conditional_active"),
  req("Art. 24–25", "Controller accountability and data protection by design and by default", "Accountability"),
  req("Art. 27", "Designate a representative in the EU", "Accountability", "conditional_active"),
  req("Art. 28 (controller)", "Use processors only under an Art. 28(3) compliant contract", "Processors", "conditional_active"),
  req("Art. 28–29 (processor)", "Process only on documented controller instructions; flow down to sub-processors", "Processors", "conditional_active"),
  req("Art. 30", "Maintain records of processing activities", "Accountability", "conditional_active", "justification_required"),
  req("Art. 32", "Security of processing appropriate to the risk", "Security"),
  req("Art. 33", "Notify the supervisory authority of breaches within 72 hours", "Security"),
  req("Art. 34", "Communicate high-risk breaches to data subjects", "Security", "conditional_active"),
  req("Art. 35", "Data protection impact assessment for high-risk processing", "Accountability", "conditional_active"),
  req("Art. 37–39", "Designate a Data Protection Officer", "Accountability", "conditional_active"),
  req("Art. 44–49", "Lawful mechanism for transfers outside the EEA (adequacy, SCCs, BCRs)", "International transfers", "conditional_active"),
];
