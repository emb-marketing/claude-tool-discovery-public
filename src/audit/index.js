/**
 * Audit stage entrypoint.
 *
 * `auditAll(routedEvaluations, opts)` walks each direct-pipeline
 * evaluation and attaches an `auditFindings: AuditFinding[]` array.
 * Existing fields are preserved untouched — downstream stages (interactive
 * plan-builder, report renderer) opt into using the findings if present.
 *
 * The audit *always* produces ≥1 finding per evaluation:
 *   - GitHub URLs go through the clone+walk path (auditGithub).
 *   - Other direct kinds (npm, anthropic-skill, mcp-server) use the
 *     metadata-only LLM path (auditDirectMetadata).
 *   - The IG pipeline is unaffected — IG evaluations come pre-classified
 *     into per-candidate kinds, and `auditAll` will treat each just like
 *     the direct path. Callers can opt out by passing { audit: false }
 *     at the library or CLI level.
 *
 * Failures inside the audit never throw — they degrade to a deterministic
 * fallback finding so the pipeline always finishes.
 */

import { auditGithub } from "./github.js";
import { auditDirectMetadata } from "./direct-llm.js";
import { deterministicFinding } from "./finding.js";

/**
 * @param {Array} evaluations
 * @param {{
 *   audit?: boolean,
 *   dry?: boolean,
 *   minAuditConfidence?: number, // skip clone for ev.confidence < this
 * }} [opts]
 * @returns {Promise<Array>} — same shape, with `auditFindings` populated
 */
export async function auditAll(evaluations, opts = {}) {
  if (opts.audit === false) {
    // Audit explicitly disabled: still attach a single deterministic finding
    // so downstream renderers have something uniform to display.
    return evaluations.map((ev) => ({
      ...ev,
      auditFindings: [deterministicFinding(ev)],
    }));
  }

  const subOpts = { dry: !!opts.dry };
  const minConf = typeof opts.minAuditConfidence === "number"
    ? opts.minAuditConfidence
    : null;

  const out = [];
  for (const ev of evaluations) {
    let findings;

    // Confidence gate (used by the media pipeline). Explicit candidates
    // always have confidence === 1.0 and pass; inferred candidates below
    // the gate get a deterministic skip-finding and avoid the clone.
    if (
      minConf != null &&
      typeof ev.confidence === "number" &&
      ev.confidence < minConf
    ) {
      const skipFinding = deterministicFinding(ev);
      const conf = ev.confidence.toFixed(2);
      const gate = minConf.toFixed(2);
      skipFinding.rationale.notes.push(
        `Audit skipped — confidence ${conf} < gate ${gate}.`
      );
      out.push({ ...ev, auditFindings: [skipFinding] });
      continue;
    }

    try {
      findings = await auditOne(ev, subOpts);
    } catch (err) {
      const fallback = deterministicFinding(ev);
      fallback.rationale.notes.push(`Audit error: ${err.message}`);
      findings = [fallback];
    }
    if (!findings || findings.length === 0) {
      findings = [deterministicFinding(ev)];
    }
    out.push({ ...ev, auditFindings: findings });
  }
  return out;
}

async function auditOne(ev, opts) {
  if (ev.kind === "github") return auditGithub(ev, opts);
  if (ev.kind === "npm" || ev.kind === "anthropic-skill" || ev.kind === "mcp-server") {
    return auditDirectMetadata(ev, opts);
  }
  // Unknown kind — fall back to a single whole-repo finding.
  return [deterministicFinding(ev)];
}

export { deterministicFinding };
