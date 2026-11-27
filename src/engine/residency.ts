import { LEGAL_DISCLAIMER } from "../catalog/frameworks.ts";
import { DPDP_RESTRICTED, EU_ADEQUACY, SOURCES_LAST_VERIFIED, UK_ADEQUACY, countryName, isEea } from "../catalog/countries.ts";
import { LOCALISATION_RULES, MECHANISMS } from "../catalog/residency.ts";
import { SPECIAL_CATEGORY_IDS } from "../catalog/data-categories.ts";
import type { ResidencyResult } from "../types.ts";

export interface FlowInput {
  origin_country: string;
  destination_country: string;
  data_categories: string[];
  transfer_mechanism: string | null;
  /** Licence codes from the Layer A answers, used by the sectoral localisation rules. */
  licences?: string[];
}

export interface ResidencyAssessment {
  cross_border: boolean;
  results: ResidencyResult[];
  /** Worst outcome across regimes — what the UI badges and the report leads with. */
  overall: ResidencyResult["outcome"];
  tia_required: boolean;
  sources_last_verified: string;
}

const SEVERITY: Record<ResidencyResult["outcome"], number> = {
  allowed: 0, allowed_with_safeguards: 1, undetermined: 2, restricted: 3, prohibited: 4,
};

const hasSpecial = (categories: string[]) => categories.some((c) => SPECIAL_CATEGORY_IDS.includes(c));

function gdprChapterV(f: FlowInput): ResidencyResult | null {
  if (!isEea(f.origin_country)) return null;
  const to = f.destination_country;
  if (isEea(to)) {
    return {
      regime: "GDPR Chapter V",
      outcome: "allowed",
      required_mechanisms: [],
      tia_required: false,
      rationale: `${countryName(to)} is in the EEA, so this is not a restricted transfer.`,
      citations: ["GDPR Chapter V"],
      confidence: "high",
      requires_human_review: false,
    };
  }
  const adequacy = EU_ADEQUACY[to];
  if (adequacy?.full) {
    return {
      regime: "GDPR Chapter V",
      outcome: "allowed",
      required_mechanisms: [MECHANISMS.adequacy],
      tia_required: false,
      rationale: `${countryName(to)} benefits from an EU adequacy decision, so no additional transfer tool is required.`,
      citations: ["GDPR Art. 45"],
      confidence: "high",
      requires_human_review: true,
    };
  }
  if (adequacy && !adequacy.full) {
    return {
      regime: "GDPR Chapter V",
      outcome: "allowed_with_safeguards",
      required_mechanisms: [MECHANISMS.adequacy, MECHANISMS.sccs],
      tia_required: true,
      rationale: `${countryName(to)} has only a partial adequacy decision. ${adequacy.note ?? ""} If the importer falls outside it, Art. 46 safeguards and a transfer impact assessment are required.`.trim(),
      citations: ["GDPR Art. 45", "GDPR Art. 46"],
      confidence: "medium",
      requires_human_review: true,
    };
  }
  return {
    regime: "GDPR Chapter V",
    outcome: "allowed_with_safeguards",
    required_mechanisms: [MECHANISMS.sccs, MECHANISMS.bcrs],
    tia_required: true,
    rationale: `${countryName(to)} has no EU adequacy decision, so an Art. 46 transfer tool and a transfer impact assessment are required${hasSpecial(f.data_categories) ? ". Special category data raises the bar for supplementary measures" : ""}.`,
    citations: ["GDPR Art. 46", "Schrems II (C-311/18)"],
    confidence: "high",
    requires_human_review: true,
  };
}

function ukTransfers(f: FlowInput): ResidencyResult | null {
  if (f.origin_country !== "GB") return null;
  const to = f.destination_country;
  if (to === "GB") return null;
  if (isEea(to) || UK_ADEQUACY[to]?.full) {
    return {
      regime: "UK GDPR transfers",
      outcome: "allowed",
      required_mechanisms: [MECHANISMS.adequacy],
      tia_required: false,
      rationale: `${countryName(to)} is covered by UK adequacy regulations.`,
      citations: ["UK GDPR Art. 45", "DPA 2018"],
      confidence: "medium",
      requires_human_review: true,
    };
  }
  return {
    regime: "UK GDPR transfers",
    outcome: "allowed_with_safeguards",
    required_mechanisms: [MECHANISMS.uk_idta],
    tia_required: true,
    rationale: `${countryName(to)} is not covered by UK adequacy regulations, so the IDTA or the UK Addendum to the EU SCCs applies, with a transfer risk assessment.`,
    citations: ["UK GDPR Art. 46", "ICO IDTA"],
    confidence: "high",
    requires_human_review: true,
  };
}

function dpdpTransfers(f: FlowInput): ResidencyResult | null {
  if (f.origin_country !== "IN" || f.destination_country === "IN") return null;
  if (DPDP_RESTRICTED.includes(f.destination_country)) {
    return {
      regime: "DPDP s.16",
      outcome: "prohibited",
      required_mechanisms: [],
      tia_required: false,
      rationale: `${countryName(f.destination_country)} is on the restricted list notified under s.16.`,
      citations: ["DPDP Act 2023, s.16"],
      confidence: "high",
      requires_human_review: true,
    };
  }
  return {
    regime: "DPDP s.16",
    outcome: "allowed",
    required_mechanisms: [MECHANISMS.dpa],
    tia_required: false,
    rationale: "DPDP permits transfers except to countries the Central Government restricts by notification, and no restriction applies to this destination. Sectoral localisation rules may still apply, and any processor must be under a valid s.8(2) contract.",
    citations: ["DPDP Act 2023, s.16", "DPDP Act 2023, s.8(2)"],
    confidence: "medium",
    requires_human_review: true,
  };
}

function localisation(f: FlowInput): ResidencyResult[] {
  if (f.destination_country === f.origin_country) return [];
  return LOCALISATION_RULES.filter((rule) => {
    if (rule.origin !== f.origin_country) return false;
    if (!rule.data_categories.some((c) => f.data_categories.includes(c))) return false;
    if (rule.applies_when?.licences) {
      return (f.licences ?? []).some((l) => rule.applies_when!.licences!.includes(l));
    }
    return true;
  }).map((rule) => ({
    regime: rule.regime,
    outcome: rule.outcome_when_leaving,
    required_mechanisms: [MECHANISMS.localisation],
    tia_required: false,
    rationale: `${rule.requirement}${rule.note ? ` ${rule.note}` : ""}`,
    citations: [rule.citation],
    confidence: "medium" as const,
    requires_human_review: true,
  }));
}

export function assessFlow(f: FlowInput): ResidencyAssessment {
  const crossBorder = f.origin_country !== f.destination_country;
  if (!crossBorder) {
    return {
      cross_border: false,
      results: [{
        regime: "Domestic",
        outcome: "allowed",
        required_mechanisms: [],
        tia_required: false,
        rationale: `Data stays in ${countryName(f.origin_country)}; no cross-border rules engage.`,
        citations: [],
        confidence: "high",
        requires_human_review: false,
      }],
      overall: "allowed",
      tia_required: false,
      sources_last_verified: SOURCES_LAST_VERIFIED,
    };
  }

  const results = [gdprChapterV(f), ukTransfers(f), dpdpTransfers(f), ...localisation(f)]
    .filter((r): r is ResidencyResult => r !== null);

  if (!results.length) {
    results.push({
      regime: "No rule matched",
      outcome: "undetermined",
      required_mechanisms: [],
      tia_required: false,
      rationale: `No residency rule is modelled for ${countryName(f.origin_country)} → ${countryName(f.destination_country)}. Check local law before relying on this.`,
      citations: [],
      confidence: "low",
      requires_human_review: true,
    });
  }

  // A mechanism already recorded on the flow downgrades nothing by itself, but its absence is worth saying.
  if (f.transfer_mechanism === "none_yet") {
    results.push({
      regime: "Transfer tool",
      outcome: "restricted",
      required_mechanisms: [MECHANISMS.sccs],
      tia_required: true,
      rationale: "The register records no transfer mechanism for this flow, so the transfer is currently without a lawful basis.",
      citations: ["GDPR Art. 44"],
      confidence: "high",
      requires_human_review: true,
    });
  }

  const overall = results.reduce<ResidencyResult["outcome"]>(
    (worst, r) => (SEVERITY[r.outcome] > SEVERITY[worst] ? r.outcome : worst), "allowed",
  );

  return {
    cross_border: true,
    results,
    overall,
    tia_required: results.some((r) => r.tia_required),
    sources_last_verified: SOURCES_LAST_VERIFIED,
  };
}

export const RESIDENCY_DISCLAIMER = LEGAL_DISCLAIMER;
