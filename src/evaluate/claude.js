/**
 * LLM-backed quality assessment.
 *
 * Given a structured evaluation record from one of the per-kind
 * evaluators (github / npm / anthropic-skill / mcp), ask Claude for:
 *
 *   - whatItIs:     one-line categorical label
 *   - whatItDoes:   2–3 line plain-English description
 *   - runtimeShape: which environment(s) it makes sense in
 *                   (one of: "local-cli", "background-agent", "either",
 *                    "browser-only", "skip")
 *   - rationale:    one paragraph reasoning behind the runtime shape
 *
 * The Router consumes `runtimeShape` + `qualityFlags` to pick a target.
 *
 * This stays in-process. Sequential SDK calls beat subagent fan-out for
 * 1–4 candidates per post (see plan trade-off #4).
 */

import Anthropic from "@anthropic-ai/sdk";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";

let _client = null;
function client() {
  if (_client) return _client;
  if (!config.anthropicApiKey) {
    throw new Error("ANTHROPIC_API_KEY not set");
  }
  _client = new Anthropic({ apiKey: config.anthropicApiKey });
  return _client;
}

const SYSTEM = [
  "You assess open-source Claude Code skills, MCP servers, and developer tools.",
  "You are deciding whether the artifact belongs in a local Claude/Codex development environment or should be skipped.",
  "Output ONLY JSON, no prose.",
].join(" ");

const SCHEMA_NOTE = [
  "Output JSON of the form:",
  "{",
  '  "whatItIs": "one short label, e.g. \\"Claude skill for parsing receipts\\"",',
  '  "whatItDoes": "2-3 sentence plain-English description; cite specific capabilities",',
  '  "runtimeShape": "local-cli" | "background-agent" | "either" | "browser-only" | "skip",',
  '  "rationale": "one paragraph explaining the runtime decision, citing concrete signals (filesystem use, scheduling, headless suitability, dependency on local IDE state, etc.)"',
  "}",
  "",
  "Definitions:",
  "- local-cli       — needs a local IDE / filesystem / dev workflow",
  "- background-agent — automation, scheduled jobs, or headless monitoring; mark this for manual review because the public CLI is local-first",
  "- either          — general-purpose; useful in a local Claude/Codex workflow",
  "- browser-only    — needs a browser environment we can't replicate headlessly",
  "- skip            — low quality, no license, broken, redundant, or out of scope",
].join("\n");

/**
 * @param {object} evaluation — output of one of the per-kind evaluators
 * @returns {Promise<object>} — adds whatItIs/whatItDoes/runtimeShape/rationale fields
 */
export async function assessWithClaude(evaluation) {
  const cacheKey = JSON.stringify({
    url: evaluation.url,
    kind: evaluation.kind,
    flags: evaluation.qualityFlags,
  });

  return withCache("eval-claude", cacheKey, config.cacheTtl.githubMeta, async () => {
    const userMsg = buildPrompt(evaluation);
    const resp = await client().messages.create({
      model: config.evaluatorModel,
      max_tokens: 700,
      system: SYSTEM,
      messages: [{ role: "user", content: userMsg }],
    });

    const text = resp.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) {
      return {
        ...evaluation,
        whatItIs: evaluation.name || evaluation.url,
        whatItDoes: evaluation.summary || "(no description available)",
        runtimeShape: "either",
        rationale: "Claude assessment unavailable; defaulting to 'either'.",
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      parsed = {};
    }
    return {
      ...evaluation,
      whatItIs: parsed.whatItIs || evaluation.name || evaluation.url,
      whatItDoes:
        parsed.whatItDoes || evaluation.summary || "(no description available)",
      runtimeShape: VALID_SHAPES.has(parsed.runtimeShape) ? parsed.runtimeShape : "either",
      rationale: parsed.rationale || "(no rationale)",
    };
  });
}

const VALID_SHAPES = new Set([
  "local-cli",
  "background-agent",
  "either",
  "browser-only",
  "skip",
]);

function buildPrompt(ev) {
  const lines = [
    `Kind: ${ev.kind}`,
    `URL: ${ev.url}`,
    `Name: ${ev.name || "(unknown)"}`,
    `Summary: ${ev.summary || "(none)"}`,
    `Quality flags: ${(ev.qualityFlags || []).join(", ") || "(none)"}`,
  ];
  if (ev.provenance) {
    lines.push("Provenance:");
    for (const [k, v] of Object.entries(ev.provenance)) {
      if (v == null) continue;
      const val =
        Array.isArray(v) ? v.slice(0, 8).join(", ") : String(v).slice(0, 200);
      lines.push(`  - ${k}: ${val}`);
    }
  }
  if (ev.readmeExcerpt) {
    lines.push("");
    lines.push("README excerpt:");
    lines.push("```");
    lines.push(ev.readmeExcerpt.slice(0, 1500));
    lines.push("```");
  }
  lines.push("");
  lines.push(SCHEMA_NOTE);
  return lines.join("\n");
}
