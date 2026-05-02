/**
 * AuditFinding — the unit the deep-audit emits per installable artifact.
 *
 * Each finding becomes one Step in the implementation plan. Findings carry
 * their own recommendation, confidence, and a structured rationale so the
 * plan renderer can show "why implement" / "why skip" without re-deriving.
 *
 * Shape:
 *   {
 *     id:             string,        // stable per artifact ("skills/foo")
 *     artifactKind:   ArtifactKind,
 *     name:           string,
 *     pathInRepo:     string | null, // null for non-GitHub
 *     recommendation: "implement" | "skip" | "ambiguous",
 *     confidence:     number,        // 0..1 — drives Q&A gating
 *     rationale: {
 *       summary: string,
 *       pros:    string[],
 *       cons:    string[],
 *       notes:   string[],
 *     },
 *     suggestedAction: {
 *       action:  StepAction,
 *       payload: object,
 *     } | null,
 *   }
 *
 * The deterministic builder below is what we fall back to when the LLM
 * call is unavailable (no API key, network error, malformed JSON).
 * Mirrors the fallback-friendly pattern in src/interactive/questions.js.
 */

import { homedir } from "node:os";
import { join } from "node:path";

const ARTIFACT_KINDS = new Set([
  "skill",
  "mcp-server",
  "slash-command",
  "hook",
  "agent",
  "cli-tool",
  "npm-package",
  "directory",
  "whole-repo",
]);

const RECOMMENDATIONS = new Set(["implement", "skip", "ambiguous"]);

const STEP_ACTIONS = new Set([
  "install-local-skill",
  "add-mcp-entry-local",
  "add-mcp-entry-global",
  "npm-install-local",
  "queue-vps-install",
  "git-clone-local",
  "skip",
]);

/**
 * Validate a raw finding object (e.g. parsed from LLM JSON) and coerce it
 * into the canonical shape. Returns null when the input is unsalvageable.
 */
export function normalizeFinding(raw) {
  if (!raw || typeof raw !== "object") return null;

  const artifactKind = ARTIFACT_KINDS.has(raw.artifactKind)
    ? raw.artifactKind
    : "whole-repo";
  const recommendation = RECOMMENDATIONS.has(raw.recommendation)
    ? raw.recommendation
    : "ambiguous";

  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0.5;
  confidence = Math.min(1, Math.max(0, confidence));

  const r = raw.rationale && typeof raw.rationale === "object" ? raw.rationale : {};
  const rationale = {
    summary: String(r.summary || "").slice(0, 400),
    pros: Array.isArray(r.pros) ? r.pros.map(String).slice(0, 8) : [],
    cons: Array.isArray(r.cons) ? r.cons.map(String).slice(0, 8) : [],
    notes: Array.isArray(r.notes) ? r.notes.map(String).slice(0, 8) : [],
  };

  let suggestedAction = null;
  if (raw.suggestedAction && typeof raw.suggestedAction === "object") {
    const a = raw.suggestedAction;
    if (STEP_ACTIONS.has(a.action)) {
      suggestedAction = {
        action: a.action,
        payload: a.payload && typeof a.payload === "object" ? a.payload : {},
      };
    }
  }

  return {
    id: String(raw.id || `finding-${Math.random().toString(36).slice(2, 8)}`),
    artifactKind,
    name: String(raw.name || raw.id || "candidate"),
    pathInRepo: raw.pathInRepo ? String(raw.pathInRepo) : null,
    recommendation,
    confidence,
    rationale,
    suggestedAction,
  };
}

/**
 * Build the default suggestedAction for an artifact, given the routed
 * candidate it came from. Used by the deterministic-fallback finding
 * builder and as a sanity default when the LLM omits suggestedAction.
 */
export function defaultActionFor(artifact, candidate) {
  const route = candidate?.route || "local";
  if (route === "skip") {
    return { action: "skip", payload: {} };
  }
  if (route === "vps") {
    return { action: "queue-vps-install", payload: {} };
  }

  const skillName =
    artifact.name?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
    "candidate";

  switch (artifact.artifactKind) {
    case "skill":
    case "agent":
    case "slash-command":
    case "hook":
      return {
        action: "install-local-skill",
        payload: {
          scope: "global",
          skillName,
          sourceUrl: candidate?.url || null,
          subPath: artifact.pathInRepo || null,
        },
      };
    case "mcp-server":
      return {
        action: "add-mcp-entry-global",
        payload: {
          scope: "global",
          name: skillName,
          entry: { command: "node", args: [candidate?.url || ""] },
        },
      };
    case "npm-package":
    case "cli-tool":
      return {
        action: "npm-install-local",
        payload: {
          pkg: candidate?.name || skillName,
          projectDir: join(homedir(), "projects"),
        },
      };
    case "directory":
      // The user's typical decision for a directory inside a non-installable
      // repo (cookbooks/, examples/) is "skim and cherry-pick" — there is
      // no clean executor for that. We default to skip; the Q&A flow lets
      // the user override to git-clone-local if they really want the whole
      // repo on disk.
      return { action: "skip", payload: {} };
    default:
      return {
        action: "install-local-skill",
        payload: {
          scope: "global",
          skillName,
          sourceUrl: candidate?.url || null,
        },
      };
  }
}

/**
 * Deterministic finding builder for a directory descriptor coming out of
 * `classifyDirectories()`. Used when the LLM rationale layer is
 * unavailable (no API key, --dry, or call failed).
 *
 * The descriptor's `defaultRecommendation` / `defaultConfidence` /
 * `defaultNote` come from the directory-name heuristic in walk.js. Repo-
 * level cons (no-license, archived, stale) are layered in so a "skip"
 * finding still mentions why.
 */
export function buildDirectoryFinding(candidate, descriptor) {
  const ctx = descriptor.context || {};
  const hintRec = ctx.defaultRecommendation || "ambiguous";
  const hintConf = ctx.defaultConfidence ?? 0.55;
  const route = candidate.route || "local";

  // Repo-wide skip beats any per-directory hint.
  const recommendation = route === "skip" ? "skip" : hintRec;
  const confidence = route === "skip" ? 0.95 : hintConf;

  const pros = [];
  const cons = [];
  const notes = [];
  if (ctx.defaultNote) notes.push(ctx.defaultNote);
  if (ctx.childCount > 0) {
    notes.push(
      `${ctx.childCount} entries inside${
        ctx.childPreview?.length
          ? ` (e.g. ${ctx.childPreview.slice(0, 4).join(", ")})`
          : ""
      }.`
    );
  }
  const flags = candidate.qualityFlags || [];
  if (flags.includes("no-license")) cons.push("Repo has no LICENSE file.");
  if (flags.includes("archived")) cons.push("Repo is archived.");
  if (flags.includes("stale-12mo")) cons.push("Repo has no commits in over 12 months.");
  if (flags.includes("dry-run")) notes.push("Dry-run mode — deterministic finding only, no LLM rationale.");

  const summary = `${descriptor.name}/ — ${
    ctx.defaultNote?.replace(/\.$/, "") || "directory inside repo"
  }`;

  return {
    id: `dir-${descriptor.pathInRepo}`,
    artifactKind: "directory",
    name: descriptor.name,
    pathInRepo: descriptor.pathInRepo,
    recommendation,
    confidence,
    rationale: { summary: summary.slice(0, 400), pros, cons, notes },
    suggestedAction: defaultActionFor(
      {
        artifactKind: "directory",
        name: descriptor.name,
        pathInRepo: descriptor.pathInRepo,
      },
      candidate
    ),
  };
}

/**
 * Build a deterministic finding from the routed candidate alone. No LLM,
 * no clone — purely a function of what the evaluator already produced.
 *
 * Used when:
 *   - No installable artifacts were detected in a cloned repo (one
 *     "whole-repo" finding stands in)
 *   - The LLM rationale call failed
 *   - --no-audit was passed (then this gets the user a still-readable plan)
 */
export function deterministicFinding(candidate, opts = {}) {
  const { artifactKind = "whole-repo", name, pathInRepo = null } = opts;
  const route = candidate.route || "skip";
  const flags = candidate.qualityFlags || [];

  const isSkip = route === "skip";
  const recommendation = isSkip ? "skip" : route === "both" ? "ambiguous" : "implement";

  const pros = [];
  const cons = [];
  const notes = [];

  if (candidate.provenance?.license) pros.push(`Licensed: ${candidate.provenance.license}`);
  if (candidate.provenance?.stars != null) pros.push(`${candidate.provenance.stars} GitHub stars`);
  if (candidate.provenance?.lastCommit) {
    notes.push(`Last commit: ${candidate.provenance.lastCommit}`);
  }
  if (flags.includes("no-license")) cons.push("No LICENSE file detected");
  if (flags.includes("archived")) cons.push("Repository is archived");
  if (flags.includes("disabled")) cons.push("Repository is disabled");
  if (flags.includes("stale-12mo")) cons.push("No commits in over 12 months");
  if (flags.includes("quiet-6mo")) notes.push("No commits in over 6 months");
  if (flags.includes("inactive-fork")) cons.push("Inactive fork — no divergence from parent");
  if (flags.includes("thin-readme")) notes.push("README is thin (<200 chars)");
  if (flags.includes("dry-run")) notes.push("Dry-run mode — no real evaluation performed");

  const summary =
    candidate.routeReason ||
    candidate.rationale ||
    candidate.whatItDoes ||
    `${artifactKind} candidate`;

  const finding = {
    id: pathInRepo || candidate.url || candidate.kind,
    artifactKind,
    name: name || candidate.name || candidate.url || "candidate",
    pathInRepo,
    recommendation,
    confidence: candidate.confidence ?? 0.7,
    rationale: { summary: summary.slice(0, 400), pros, cons, notes },
    suggestedAction: defaultActionFor(
      { artifactKind, name: name || candidate.name, pathInRepo },
      candidate
    ),
  };

  return finding;
}

export const FINDING_INTERNAL = { ARTIFACT_KINDS, RECOMMENDATIONS, STEP_ACTIONS };
