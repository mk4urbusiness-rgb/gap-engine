/**
 * Indicative (entity_type, tier) → RBI instrument lookup. The regulator defines applicability, so this is data,
 * not questions. RBI consolidates and reissues directions frequently: verify every entry against the current
 * RBI Master Directions before use, and re-pin when a direction is reissued.
 */
export interface RbiInstrument {
  name: string;
  applies_because: string;
}

const COMMON_KYC: RbiInstrument = { name: "Master Direction – Know Your Customer (KYC) Direction", applies_because: "All regulated entities" };
const IT_OUTSOURCING: RbiInstrument = { name: "Master Direction on Outsourcing of Information Technology Services", applies_because: "Banks and NBFCs outsourcing IT services" };
const IT_GOVERNANCE: RbiInstrument = { name: "Master Direction on Information Technology Governance, Risk, Controls and Assurance Practices", applies_because: "Banks and NBFCs in Middle, Upper and Top layers" };
const PSO_CYBER: RbiInstrument = { name: "Master Direction on Cyber Resilience and Digital Payment Security Controls for non-bank Payment System Operators", applies_because: "Non-bank PSOs (PAs, PPI issuers)" };

export const RBI_LOOKUP: Record<string, (layer?: string) => RbiInstrument[]> = {
  bank: () => [
    IT_GOVERNANCE,
    { name: "Cyber Security Framework in Banks", applies_because: "Scheduled commercial banks" },
    { name: "Master Direction on Digital Payment Security Controls", applies_because: "Banks offering digital payment products" },
    IT_OUTSOURCING,
    COMMON_KYC,
  ],
  nbfc: (layer) => [
    ...(layer && layer !== "base"
      ? [IT_GOVERNANCE]
      : [{ name: "IT Framework for the NBFC Sector (base-layer baseline requirements)", applies_because: "Base-layer NBFCs, or layer unconfirmed" }]),
    IT_OUTSOURCING,
    ...(layer === "upper" || layer === "top"
      ? [{ name: "Scale Based Regulation – enhanced governance and risk requirements for Upper/Top layer", applies_because: `NBFC in ${layer} layer` }]
      : []),
    COMMON_KYC,
  ],
  pa: () => [
    { name: "Directions on Regulation of Payment Aggregators (incl. baseline technology recommendations)", applies_because: "Authorised Payment Aggregators" },
    PSO_CYBER,
    COMMON_KYC,
  ],
  ppi: () => [
    { name: "Master Directions on Prepaid Payment Instruments", applies_because: "PPI issuers" },
    PSO_CYBER,
    COMMON_KYC,
  ],
  aa: () => [
    { name: "Master Direction – NBFC Account Aggregator (Reserve Bank) Directions", applies_because: "NBFC-AA registration" },
    IT_OUTSOURCING,
  ],
  cic: () => [
    { name: "Credit Information Companies (Regulation) Act and CIC Regulations / RBI directions for CICs", applies_because: "Registered Credit Information Companies" },
  ],
};

export function rbiInstruments(entityTypes: string[], layer?: string): (RbiInstrument & { entity_type: string })[] {
  const seen = new Set<string>();
  return entityTypes.flatMap((t) =>
    (RBI_LOOKUP[t]?.(layer) ?? [])
      .filter((i) => !seen.has(i.name) && seen.add(i.name))
      .map((i) => ({ ...i, entity_type: t })),
  );
}
