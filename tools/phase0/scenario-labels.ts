/**
 * Scenario labels for the Devnet experiment.
 *
 * RENAME (2026-12-08, Phase 0 closeout): the SPL scenarios were originally
 * labelled `usdc-referenced` / `usdc-unreferenced`, which implied that genuine
 * Circle USDC had been used. It had not: the asset is a self-issued 6-decimal
 * Devnet mint with no monetary value. The labels are now asset-accurate.
 *
 * Chain evidence is untouched by this rename. Only presentation labels changed,
 * and `canonicalScenario()` still resolves the old names so previously committed
 * evidence keeps loading and the proof stays reproducible.
 */

export type ScenarioLabel =
  | "token-referenced"
  | "token-unreferenced"
  | "sol-valued"
  | "unsupported-mint";

const LEGACY: Record<string, ScenarioLabel> = {
  "usdc-referenced": "token-referenced",
  "usdc-unreferenced": "token-unreferenced",
  "sol-valued": "sol-valued",
  "unsupported-mint": "unsupported-mint",
};

/** Maps any historical label onto the current one; unknown labels pass through. */
export function canonicalScenario(label: string): ScenarioLabel {
  return LEGACY[label] ?? (label as ScenarioLabel);
}

/** True when the label described the self-issued test token under an old name. */
export function wasLegacyUsdcLabel(label: string): boolean {
  return label.startsWith("usdc-");
}
