/**
 * Evaluator dispatcher.
 *
 * Given a candidate `{ kind, url, ... }`, fetch the canonical metadata
 * for that kind, then run the LLM-backed assessment to derive runtimeShape
 * + rationale that the Router can act on.
 *
 * The evaluation record returned by this module is the input to the
 * Router and the Reporter.
 */

import { evaluateGithub } from "./github.js";
import { evaluateNpm } from "./npm.js";
import { evaluateAnthropicSkill } from "./anthropic-skill.js";
import { evaluateMcp } from "./mcp.js";
import { assessWithClaude } from "./claude.js";

async function fetchMetadata(candidate) {
  switch (candidate.kind) {
    case "github":
      return evaluateGithub(candidate.url);
    case "npm":
      return evaluateNpm(candidate.url);
    case "anthropic-skill":
      return evaluateAnthropicSkill(candidate.url);
    case "mcp-server":
      return evaluateMcp(candidate.url);
    case "doc-link":
      // Generic page; fall back to a thin record without LLM call.
      return {
        kind: "doc-link",
        url: candidate.url,
        name: candidate.url,
        summary: "Generic documentation/article link mentioned by the post.",
        provenance: {},
        readmeExcerpt: "",
        installSnippet: null,
        qualityFlags: ["doc-link-only"],
      };
    default:
      throw new Error(`Unknown candidate kind: ${candidate.kind}`);
  }
}

/**
 * Evaluate a single candidate end-to-end.
 *
 * Errors during metadata fetch are caught — we return a degraded record
 * so a single failed candidate doesn't kill the whole report.
 *
 * @param {object} candidate
 * @returns {Promise<object>}
 */
export async function evaluateCandidate(candidate) {
  let meta;
  try {
    meta = await fetchMetadata(candidate);
  } catch (err) {
    return {
      kind: candidate.kind,
      url: candidate.url,
      name: candidate.metadata?.name || candidate.url,
      summary: candidate.metadata?.description || "",
      provenance: {},
      readmeExcerpt: "",
      installSnippet: null,
      qualityFlags: ["fetch-failed"],
      whatItIs: candidate.metadata?.name || "(unknown — fetch failed)",
      whatItDoes:
        candidate.metadata?.description ||
        `Could not fetch metadata: ${err.message}`,
      runtimeShape: "skip",
      rationale: "Metadata fetch failed; recommend manual review before installing.",
      confidence: candidate.confidence ?? 0,
    };
  }

  // Skip the LLM call for doc-link only — there's nothing meaningful to assess.
  if (meta.kind === "doc-link") {
    return {
      ...meta,
      whatItIs: "Documentation link",
      whatItDoes: meta.summary,
      runtimeShape: "skip",
      rationale: "Generic article/doc; not an installable artifact.",
      confidence: candidate.confidence ?? 1.0,
    };
  }

  const assessed = await assessWithClaude(meta);
  return {
    ...assessed,
    confidence: candidate.confidence ?? 1.0,
  };
}

/**
 * Evaluate all candidates sequentially. Sequential beats parallel here
 * because each call is small and prompt-cache friendly.
 */
export async function evaluateAll(candidates) {
  const out = [];
  for (const c of candidates) {
    out.push(await evaluateCandidate(c));
  }
  return out;
}
