/**
 * Markdown report rendering + disk write.
 *
 * Every payload that touches disk goes through `redact()` first.
 *
 * Report layout matches the schema in the architecture plan:
 *   - Front-matter: input URL, mode, capture date, caption excerpt
 *   - Summary table
 *   - Per-candidate sections
 *   - Inference notes (only if applicable)
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { config } from "../config.js";
import { redact, looksRedacted } from "./redact.js";

function todayISODate() {
  return new Date().toISOString().slice(0, 10);
}

function slugify(s) {
  return (s || "")
    .toString()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "report";
}

function captionExcerpt(caption) {
  if (!caption) return "(no caption)";
  const t = caption.replace(/\s+/g, " ").trim();
  return t.length <= 240 ? t : `${t.slice(0, 240)}…`;
}

function routeBadge(route) {
  switch (route) {
    case "local": return "🖥️ local";
    case "vps":   return "remote";
    case "both":  return "local";
    case "skip":  return "⏭️ skip";
    default:      return route || "?";
  }
}

function installBlock(eval_) {
  if (eval_.installSnippet) {
    return ["```bash", eval_.installSnippet, "```"].join("\n");
  }
  if (eval_.kind === "github") {
    return [
      "```bash",
      `# Inspect first:`,
      `gh repo view ${eval_.fullName || eval_.url}`,
      `# Then clone or follow the README:`,
      `git clone ${eval_.url}.git`,
      "```",
    ].join("\n");
  }
  if (eval_.kind === "npm") {
    return ["```bash", `npm install ${eval_.name}`, "```"].join("\n");
  }
  return "_No install command derivable; see source URL._";
}

function renderRationaleBlock(rationale, recommendation) {
  if (!rationale) return [];
  const out = [];
  const isSkip = recommendation === "skip";
  if (rationale.summary) out.push(`  - _${rationale.summary}_`);
  if (Array.isArray(rationale.pros) && rationale.pros.length) {
    out.push(`  - **${isSkip ? "Considered for skip" : "Why implement"}:**`);
    for (const p of rationale.pros) out.push(`    - ${p}`);
  }
  if (Array.isArray(rationale.cons) && rationale.cons.length) {
    out.push(`  - **${isSkip ? "Why skip" : "Caveats"}:**`);
    for (const c of rationale.cons) out.push(`    - ${c}`);
  }
  if (Array.isArray(rationale.notes) && rationale.notes.length) {
    out.push(`  - **Notes:**`);
    for (const n of rationale.notes) out.push(`    - ${n}`);
  }
  return out;
}

function renderAuditFindings(findings) {
  if (!Array.isArray(findings) || findings.length === 0) return null;
  const lines = [`- **Audit findings:** ${findings.length}`];
  findings.forEach((f, i) => {
    const conf = (f.confidence ?? 0).toFixed(2);
    lines.push(
      `  ${i + 1}. **${f.recommendation}** (${conf}) — ${f.artifactKind}: ${f.name}` +
        (f.pathInRepo ? ` \`${f.pathInRepo}\`` : "")
    );
    lines.push(...renderRationaleBlock(f.rationale, f.recommendation));
  });
  return lines.join("\n");
}

function renderCandidate(idx, eval_) {
  const flags = (eval_.qualityFlags || []).filter(Boolean);
  const flagLine = flags.length > 0 ? `⚠️ ${flags.join(", ")}` : "_(none)_";

  const provLines = [];
  for (const [k, v] of Object.entries(eval_.provenance || {})) {
    if (v == null) continue;
    const val = Array.isArray(v) ? v.slice(0, 6).join(", ") : String(v);
    provLines.push(`  - ${k}: ${val}`);
  }

  const conf = (eval_.confidence ?? 1).toFixed(2);
  const auditBlock = renderAuditFindings(eval_.auditFindings);

  const lines = [
    `### ${idx + 1}. ${eval_.whatItIs || eval_.name || eval_.url}`,
    ``,
    `- **Source:** ${eval_.url}`,
    `- **Kind:** ${eval_.kind}`,
    `- **What it is:** ${eval_.whatItIs || "(unknown)"}`,
    `- **What it does:** ${eval_.whatItDoes || "(no description)"}`,
    `- **Confidence:** ${conf}`,
    `- **Provenance:**`,
    provLines.length ? provLines.join("\n") : "  - (none)",
    `- **Quality flags:** ${flagLine}`,
    `- **Recommended target:** ${routeBadge(eval_.route)}`,
    `- **Reasoning:** ${eval_.routeReason || "(none)"}`,
  ];
  if (auditBlock) lines.push(auditBlock);
  lines.push(`- **Install command:**`, ``, installBlock(eval_), ``);
  return lines.join("\n");
}

function renderSummaryTable(evals) {
  if (evals.length === 0) return "_No candidates above threshold._";
  const rows = evals.map((e, i) => {
    const conf = (e.confidence ?? 1).toFixed(2);
    const name = (e.whatItIs || e.name || e.url).slice(0, 60);
    const reason = (e.routeReason || "").replace(/\s+/g, " ").slice(0, 80);
    return `| ${i + 1} | ${name} | ${e.kind} | ${routeBadge(e.route)} | ${conf} | ${reason} |`;
  });
  return [
    `| # | Candidate | Kind | Route | Confidence | Reason |`,
    `|---|---|---|---|---|---|`,
    ...rows,
  ].join("\n");
}

/**
 * @param {object} input
 * @param {string} input.url            — original input URL
 * @param {"explicit"|"inferred"|"mixed"|"direct"} input.mode
 * @param {string|null} input.caption
 * @param {string|null} input.author
 * @param {Array} input.evaluations     — routed evaluations (above threshold)
 * @param {Array} input.nearMisses      — inferred candidates below threshold
 * @param {object|null} input.inferQuery — { terms, description } if inference ran
 * @param {string|null} input.fetchSource
 */
export function renderReport(input) {
  const date = todayISODate();
  const lines = [
    `# Discovery Report`,
    ``,
    `**Input:** ${input.url}`,
    `**Author:** ${input.author ? `@${input.author}` : "_unknown_"}`,
    `**Captured:** ${date}`,
    `**Mode:** ${input.mode}`,
    `**Fetcher:** ${input.fetchSource || "_n/a_"}`,
    `**Caption excerpt:** ${captionExcerpt(input.caption)}`,
    ``,
    `## Summary`,
    ``,
    renderSummaryTable(input.evaluations),
    ``,
    `## Candidates`,
    ``,
    input.evaluations.length === 0
      ? "_No candidates met the routing threshold._"
      : input.evaluations.map((e, i) => renderCandidate(i, e)).join("\n"),
    ``,
  ];

  if (input.inferQuery) {
    lines.push(`## Inference notes`);
    lines.push(``);
    lines.push(`- **Search description:** ${input.inferQuery.description || "(none)"}`);
    lines.push(`- **Search terms:** ${input.inferQuery.terms?.join(", ") || "(none)"}`);
    lines.push(``);
    if (input.nearMisses && input.nearMisses.length > 0) {
      lines.push(`### Near-misses (below threshold ${config.confidenceThreshold})`);
      lines.push(``);
      for (const nm of input.nearMisses.slice(0, 3)) {
        const conf = (nm.confidence ?? 0).toFixed(2);
        lines.push(`- [${nm.url}](${nm.url}) — confidence ${conf}; ${nm.metadata?.description || ""}`);
      }
      lines.push(``);
    }
  }

  lines.push(`---`);
  lines.push(`_Generated by claude-tool-discovery v0.4. Report-only output does not install anything._`);

  return lines.join("\n");
}

/**
 * Render and write to disk under config.reportDir.
 *
 * @returns {Promise<{ path: string, body: string }>}
 */
export async function writeReport(input) {
  const body = renderReport(input);
  const safe = redact(body);
  if (!looksRedacted(safe)) {
    throw new Error("Redaction sanity check failed; refusing to write report.");
  }

  const slugBase =
    input.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const slug = slugify(slugBase);
  const date = todayISODate();
  const path = join(config.reportDir, `${slug}-${date}.md`);

  await mkdir(config.reportDir, { recursive: true });
  await writeFile(path, safe, "utf8");
  return { path, body: safe };
}
