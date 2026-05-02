/**
 * GitHub deep-audit orchestrator.
 *
 * Pipeline:
 *   parse owner/repo → shallow clone → walk tree → classify artifacts
 *   → per-artifact LLM rationale (with deterministic fallback) → cleanup
 *
 * Cached for 24h keyed by owner/repo + qualityFlags signature so repeat
 * runs (or batch CI) don't re-clone.
 *
 * Returns an array of AuditFinding (always ≥1 — emits a single
 * "whole-repo" finding when no artifacts are detected).
 */

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";
import { parseGithubUrl } from "../url-kind.js";
import { shallowCloneGithub } from "./clone.js";
import {
  listFiles,
  classifyArtifacts,
  classifyDirectories,
  readRepoSignals,
  WALK_VERSION,
} from "./walk.js";
import { rationaleForArtifact } from "./rationale-llm.js";
import {
  deterministicFinding,
  buildDirectoryFinding,
  normalizeFinding,
} from "./finding.js";

/**
 * @param {object} candidate — routed evaluation (kind=github)
 * @param {{ dry?: boolean }} [opts]
 * @returns {Promise<Array>} — list of AuditFinding
 */
export async function auditGithub(candidate, opts = {}) {
  const parsed = parseGithubUrl(candidate.url);
  if (!parsed) {
    return [deterministicFinding(candidate)];
  }

  const ttlMs = (config.audit?.ttlHours ?? 24) * 60 * 60 * 1000;
  const cacheKey = JSON.stringify({
    repo: `${parsed.owner}/${parsed.repo}`,
    flags: candidate.qualityFlags || [],
    route: candidate.route,
    dry: !!opts.dry,
    walkVersion: WALK_VERSION,
  });

  return withCache("audit-github", cacheKey, ttlMs, async () => {
    return runAudit(parsed, candidate, opts);
  });
}

async function runAudit({ owner, repo }, candidate, opts) {
  // Pre-flight: route says skip → no point cloning.
  if (candidate.route === "skip") {
    return [deterministicFinding(candidate, { artifactKind: "whole-repo" })];
  }

  let cloneInfo;
  try {
    cloneInfo = await shallowCloneGithub({
      owner,
      repo,
      timeoutMs: config.audit?.cloneTimeoutMs ?? 30_000,
      maxBytes: (config.audit?.maxRepoSizeMb ?? 100) * 1024 * 1024,
    });
  } catch (err) {
    // Clone failed (rate limit, oversize, network) — fall back to a
    // single whole-repo finding using just the metadata we already have.
    const fallback = deterministicFinding(candidate, { artifactKind: "whole-repo" });
    fallback.rationale.notes.push(`Deep audit unavailable: ${err.message}`);
    return [fallback];
  }

  try {
    const files = await listFiles(cloneInfo.path);
    const artifacts = await classifyArtifacts(cloneInfo.path, files);
    const signals = await readRepoSignals(cloneInfo.path, files);

    // Path 1: Claude-Code-shaped artifacts found — one finding per artifact.
    if (artifacts.length > 0) {
      const findings = [];
      for (const art of artifacts) {
        const finding = await buildSingleFinding(
          {
            artifactKind: art.artifactKind,
            name: art.name,
            pathInRepo: art.pathInRepo || null,
            context: { ...art.context, repoSignals: signals },
          },
          candidate,
          opts
        );
        findings.push(finding);
      }
      return findings;
    }

    // Path 2: no Claude-shaped artifacts — fall back to a per-top-level-
    // directory breakdown. This is the "cookbooks-shaped repo" case: no
    // installable artifacts, but the user still wants per-thing keep/skip
    // guidance for examples/, notebooks/, tutorials/, etc.
    const dirDescriptors = await classifyDirectories(cloneInfo.path, signals);
    if (dirDescriptors.length > 0) {
      const findings = [];
      for (const desc of dirDescriptors) {
        const finding = await buildDirFinding(desc, candidate, opts);
        findings.push(finding);
      }
      return findings;
    }

    // Path 3: tiny / flat repo — single whole-repo finding.
    const wholeRepo = await buildSingleFinding(
      {
        artifactKind: "whole-repo",
        name: candidate.name || repo,
        pathInRepo: null,
        context: { excerpt: signals.readme || "", repoSignals: signals },
      },
      candidate,
      opts
    );
    return [wholeRepo];
  } finally {
    await cloneInfo.cleanup();
  }
}

/**
 * Build one finding for a Claude-Code-shaped artifact: try LLM rationale,
 * fall back to deterministic. Both paths return a normalized AuditFinding.
 */
async function buildSingleFinding(input, candidate, opts) {
  const llm = await rationaleForArtifact(
    { ...input, candidate },
    { dry: !!opts?.dry }
  ).catch(() => null);
  if (llm) {
    // Make sure suggestedAction defaults to something installable when the
    // LLM omits it but recommends implement.
    if (!llm.suggestedAction && llm.recommendation === "implement") {
      llm.suggestedAction = deterministicFinding(candidate, {
        artifactKind: input.artifactKind,
        name: input.name,
        pathInRepo: input.pathInRepo,
      }).suggestedAction;
    }
    return normalizeFinding(llm);
  }

  return deterministicFinding(candidate, {
    artifactKind: input.artifactKind,
    name: input.name,
    pathInRepo: input.pathInRepo,
  });
}

/**
 * Build one finding for a directory descriptor. Asks the LLM for a
 * "what's in here, is it worth using" rationale; falls back to the
 * deterministic directory builder (which uses name-based heuristics).
 */
async function buildDirFinding(descriptor, candidate, opts) {
  const llm = await rationaleForArtifact(
    {
      artifactKind: "directory",
      name: descriptor.name,
      pathInRepo: descriptor.pathInRepo,
      context: descriptor.context,
      candidate,
    },
    { dry: !!opts?.dry }
  ).catch(() => null);

  if (llm) {
    if (!llm.suggestedAction) {
      llm.suggestedAction = { action: "skip", payload: {} };
    }
    return normalizeFinding(llm);
  }
  return buildDirectoryFinding(candidate, descriptor);
}
