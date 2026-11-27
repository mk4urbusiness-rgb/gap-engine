import type { Requirement } from "../../types.ts";

const req = (ref: string, title: string, category: string, base: Requirement["base"] = "mandatory"): Requirement => ({
  framework_id: "dpdp", ref, title, category, base, tier: "locked",
});

export const DPDP: Requirement[] = [
  req("s.4", "Process personal data only for a lawful purpose, on consent or a legitimate use", "Grounds for processing"),
  req("s.5", "Give an itemised notice before or at the time of seeking consent", "Grounds for processing", "conditional_active"),
  req("s.6", "Consent is free, specific, informed, unconditional, unambiguous, and as easy to withdraw as to give", "Grounds for processing", "conditional_active"),
  req("s.6(7)", "Consent managed through a registered Consent Manager", "Grounds for processing", "optional"),
  req("s.7", "Processing for legitimate uses stays within the enumerated uses", "Grounds for processing", "conditional_active"),
  req("s.8(1)", "Fiduciary remains responsible for compliance, including processing by its processors", "Fiduciary obligations"),
  req("s.8(2)", "Engage Data Processors only under a valid contract", "Fiduciary obligations", "conditional_active"),
  req("s.8(3)", "Ensure completeness, accuracy and consistency where data drives decisions or is disclosed", "Fiduciary obligations"),
  req("s.8(4)", "Implement appropriate technical and organisational measures", "Fiduciary obligations"),
  req("s.8(5)", "Take reasonable security safeguards to prevent personal data breaches", "Fiduciary obligations"),
  req("s.8(6)", "Intimate personal data breaches to the Data Protection Board and affected Data Principals", "Fiduciary obligations"),
  req("s.8(7)", "Erase personal data when consent is withdrawn or the purpose is no longer served", "Fiduciary obligations"),
  req("s.8(9)", "Publish contact details of a DPO or person able to answer questions", "Fiduciary obligations"),
  req("s.8(10)", "Establish an effective grievance redressal mechanism", "Fiduciary obligations"),
  req("s.9(1)", "Obtain verifiable consent of a parent or lawful guardian before processing children's data", "Children", "conditional_active"),
  req("s.9(3)", "No tracking, behavioural monitoring or targeted advertising directed at children", "Children", "conditional_active"),
  req("s.10(2)(a)", "SDF: appoint a Data Protection Officer based in India", "Significant Data Fiduciary", "conditional_active"),
  req("s.10(2)(b)", "SDF: appoint an independent data auditor", "Significant Data Fiduciary", "conditional_active"),
  req("s.10(2)(c)", "SDF: periodic Data Protection Impact Assessment and audit", "Significant Data Fiduciary", "conditional_active"),
  req("s.11", "Right to information about processing and sharing", "Data Principal rights"),
  req("s.12", "Right to correction, completion, updating and erasure", "Data Principal rights"),
  req("s.13", "Right of grievance redressal", "Data Principal rights"),
  req("s.14", "Right to nominate", "Data Principal rights"),
  req("s.16", "Cross-border transfers respect government-notified restrictions", "Cross-border transfer", "conditional_active"),
];
