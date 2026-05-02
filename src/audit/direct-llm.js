/**
 * Deep-audit variant for non-GitHub direct URLs (npm, Anthropic skill page,
 * MCP server listing). No tree to clone — call the LLM rationale generator
 * with whatever metadata + README excerpt the evaluator already produced,
 * and emit a single AuditFinding.
 *
 * Falls back to deterministicFinding when the LLM call is unavailable.
 */

import { rationaleForArtifact } from "./rationale-llm.js";
import { deterministicFinding } from "./finding.js";

const KIND_TO_ARTIFACT = {
  npm: "npm-package",
  "anthropic-skill": "skill",
  "mcp-server": "mcp-server",
};

/**
 * @param {object} candidate — routed evaluation (non-GitHub)
 * @param {{ dry?: boolean }} [opts]
 * @returns {Promise<Array>} — exactly one AuditFinding
 */
export async function auditDirectMetadata(candidate, opts = {}) {
  const artifactKind = KIND_TO_ARTIFACT[candidate.kind] || "whole-repo";
  if (candidate.route === "skip") {
    return [deterministicFinding(candidate, { artifactKind })];
  }

  const llm = await rationaleForArtifact(
    {
      artifactKind,
      name: candidate.name || candidate.url,
      pathInRepo: null,
      context: {
        excerpt: candidate.readmeExcerpt || candidate.summary || "",
        packageJson: candidate.provenance?.pkg
          ? { name: candidate.provenance.pkg, description: candidate.summary }
          : null,
      },
      candidate,
    },
    { dry: !!opts.dry }
  ).catch(() => null);

  if (llm) return [llm];
  return [deterministicFinding(candidate, { artifactKind })];
}
