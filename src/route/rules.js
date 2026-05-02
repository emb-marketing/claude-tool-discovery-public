/**
 * Routing rules. Declarative ordered list — first matching rule wins.
 *
 * Each rule is `{ name, when(eval), route, reason }`. Adding a new rule
 * means adding an object here, no other code changes.
 *
 * Routes:
 *   - "local" — install on local Claude Code (Mac)
 *   - "vps"   — legacy/internal remote queue route
 *   - "both"  — legacy route treated as local by the public CLI flow
 *   - "skip"  — don't install
 */

import { config } from "../config.js";

const SKIP_FLAGS = new Set([
  "archived",
  "disabled",
  "no-license",
  "stale-12mo",
  "fetch-failed",
  "page-unreachable",
]);

const RULES = [
  {
    name: "low-confidence-inferred",
    when: (e) => (e.confidence ?? 1) < config.confidenceThreshold,
    route: "skip",
    reason: () =>
      `Confidence below threshold (${config.confidenceThreshold}); manual review required before install.`,
  },
  {
    name: "claude-eval-says-skip",
    when: (e) => e.runtimeShape === "skip",
    route: "skip",
    reason: (e) => e.rationale || "Evaluator marked as skip.",
  },
  {
    name: "quality-flagged",
    when: (e) =>
      (e.qualityFlags || []).some((f) => SKIP_FLAGS.has(f)),
    route: "skip",
    reason: (e) =>
      `Quality flags: ${(e.qualityFlags || [])
        .filter((f) => SKIP_FLAGS.has(f))
        .join(", ")}.`,
  },
  {
    name: "browser-only",
    when: (e) => e.runtimeShape === "browser-only",
    route: "skip",
    reason: () =>
      "Requires a browser environment we can't replicate headlessly.",
  },
  {
    name: "doc-link",
    when: (e) => e.kind === "doc-link",
    route: "skip",
    reason: () => "Generic documentation link, not an installable artifact.",
  },
  {
    name: "background-agent",
    when: (e) => e.runtimeShape === "background-agent",
    route: "skip",
    reason: (e) =>
      e.rationale ||
      "Long-running or scheduled automation is outside this local-first installer; review manually.",
  },
  {
    name: "local-cli",
    when: (e) => e.runtimeShape === "local-cli",
    route: "local",
    reason: (e) =>
      e.rationale ||
      "Tied to local IDE, filesystem, or interactive dev workflow.",
  },
  {
    name: "either",
    when: (e) => e.runtimeShape === "either",
    route: "local",
    reason: (e) =>
      e.rationale ||
      "General-purpose tool that can fit a local Claude/Codex workflow.",
  },
];

/**
 * Apply rules. Returns the routed evaluation with `route` and `routeReason`
 * fields appended.
 *
 * @param {object} evaluation
 * @returns {object}
 */
export function routeOne(evaluation) {
  for (const rule of RULES) {
    if (rule.when(evaluation)) {
      return {
        ...evaluation,
        route: rule.route,
        routeRule: rule.name,
        routeReason: rule.reason(evaluation),
      };
    }
  }
  // Fallback — should be unreachable because the rule list is exhaustive,
  // but be safe.
  return {
    ...evaluation,
    route: "skip",
    routeRule: "fallback",
    routeReason: "No routing rule matched; defaulting to skip.",
  };
}

export function routeAll(evaluations) {
  return evaluations.map(routeOne);
}
