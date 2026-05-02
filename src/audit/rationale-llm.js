/**
 * Rationale generator for the deep audit.
 *
 * For each detected artifact, ask Claude to produce a structured
 * recommendation + pros/cons/notes rationale. The output drives both
 * the plan's reasoning section and the Q&A gating decision.
 *
 * Fallback path: if config.anthropicApiKey is missing OR the call fails
 * OR the response is unparseable, return null so the orchestrator can
 * fall back to the deterministic finding builder. This mirrors how
 * src/evaluate/claude.js and src/interactive/questions.js degrade.
 */

import Anthropic from "@anthropic-ai/sdk";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";
import { normalizeFinding } from "./finding.js";

let _client = null;
function client() {
  if (_client) return _client;
  if (!config.anthropicApiKey) return null;
  _client = new Anthropic({ apiKey: config.anthropicApiKey });
  return _client;
}

const SYSTEM = [
  "You assess one thing inside an open-source repo and decide whether the user should pull it in or skip it.",
  "The 'thing' is one of: a Claude Code skill, an MCP server, a slash command, an agent, a hook, a CLI tool, OR an unclassified top-level directory inside a generic repo (e.g. examples/, cookbooks/, notebooks/, src/).",
  "For installable artifacts (skill / MCP / cli / etc.) the question is 'install or not'.",
  "For directories the question is 'is the contents of this directory worth pulling into the user's workspace, and how' — installable, cherry-pick reference, or skip.",
  "User context: local-first Claude/Codex developer workflow on a Mac or workstation.",
  "Output ONLY JSON, no prose, no markdown.",
].join(" ");

const SCHEMA = [
  'Output JSON: { "recommendation": "implement" | "skip" | "ambiguous",',
  '  "confidence": 0.0..1.0,',
  '  "rationale": { "summary": string, "pros": string[], "cons": string[], "notes": string[] },',
  '  "suggestedAction": { "action": "install-local-skill"|"add-mcp-entry-global"|"add-mcp-entry-local"|"npm-install-local"|"git-clone-local"|"skip", "payload": object } }',
  "",
  "Confidence guide: ≥0.8 means the audit is confident enough to skip the user Q&A; <0.8 means we should still ask the user.",
  "rationale.summary: one sentence headline. For directories, name what's inside and whether to pull it in.",
  "rationale.pros: 1-4 short bullets — what makes this worth using.",
  "rationale.cons: 0-4 short bullets — concerns or reasons to skip.",
  "rationale.notes: 0-4 short bullets — caveats, prerequisites, what's actually inside (filenames if useful).",
  "For directories: prefer 'skip' for tests/.github/CI; prefer 'ambiguous' for examples/cookbooks/notebooks/tutorials so the user decides via Q&A; prefer 'implement' (with action='git-clone-local') only when the directory clearly maps to a usable installable.",
].join("\n");

const WORKSPACE = [
  "User context: local Claude/Codex developer workflow on a Mac or workstation.",
  "Heavy Claude/Codex workflows — skills, MCP servers, slash commands. Prefer local tools over browser-only or vendor-locked workflows.",
  "Hard rules: skip archived repos, skip repos with no LICENSE, prefer recent activity (<12mo).",
].join(" ");

/**
 * @param {{
 *   artifactKind: string,
 *   name: string,
 *   pathInRepo: string | null,
 *   context: object,        // walker context blob (frontmatter, README excerpt)
 *   candidate: object,      // routed evaluation
 * }} input
 * @param {{ dry?: boolean }} [opts]
 * @returns {Promise<object | null>} normalized AuditFinding, or null on fallback
 */
export async function rationaleForArtifact(input, opts = {}) {
  // Dry mode: deterministic findings only — no network, no LLM call.
  if (opts.dry) return null;

  const c = client();
  if (!c) return null;

  const cacheKey = JSON.stringify({
    kind: input.artifactKind,
    name: input.name,
    path: input.pathInRepo,
    url: input.candidate?.url,
    flags: input.candidate?.qualityFlags || [],
  });

  return withCache(
    "audit-rationale",
    cacheKey,
    config.cacheTtl?.audit ?? 24 * 60 * 60 * 1000,
    async () => {
      try {
        const resp = await c.messages.create({
          model: config.evaluatorModel,
          max_tokens: 600,
          system: SYSTEM,
          messages: [{ role: "user", content: buildPrompt(input) }],
        });
        const text = resp.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) return null;
        const parsed = JSON.parse(m[0]);
        return normalizeFinding({
          id: input.pathInRepo || `${input.artifactKind}-${input.name}`,
          artifactKind: input.artifactKind,
          name: input.name,
          pathInRepo: input.pathInRepo,
          ...parsed,
        });
      } catch {
        return null;
      }
    }
  );
}

function buildPrompt({ artifactKind, name, pathInRepo, context, candidate }) {
  const lines = [
    WORKSPACE,
    "",
    `Artifact:`,
    `  kind: ${artifactKind}`,
    `  name: ${name}`,
    `  path in repo: ${pathInRepo || "(repo root)"}`,
    "",
    "Repo signals:",
    `  url: ${candidate.url}`,
    `  license: ${candidate.provenance?.license || "unknown"}`,
    `  stars: ${candidate.provenance?.stars ?? "?"}`,
    `  lastCommit: ${candidate.provenance?.lastCommit || "?"}`,
    `  qualityFlags: ${(candidate.qualityFlags || []).join(", ") || "(none)"}`,
    `  whatItIs (repo level): ${candidate.whatItIs || "?"}`,
    `  whatItDoes (repo level): ${candidate.whatItDoes || "?"}`,
    `  recommended route: ${candidate.route} — ${candidate.routeReason || ""}`,
    "",
  ];
  if (context?.frontmatter) {
    lines.push("Artifact frontmatter:");
    for (const [k, v] of Object.entries(context.frontmatter).slice(0, 6)) {
      lines.push(`  ${k}: ${String(v).slice(0, 200)}`);
    }
    lines.push("");
  }
  if (context?.packageJson) {
    lines.push("package.json snippet:");
    lines.push(JSON.stringify(context.packageJson).slice(0, 400));
    lines.push("");
  }
  if (context?.mcpJson) {
    lines.push("mcp.json:");
    lines.push(JSON.stringify(context.mcpJson).slice(0, 400));
    lines.push("");
  }
  if (artifactKind === "directory" && context?.childPreview?.length) {
    lines.push("Top entries inside the directory:");
    for (const c of context.childPreview.slice(0, 12)) lines.push(`  - ${c}`);
    if (context.childCount && context.childCount > context.childPreview.length) {
      lines.push(`  (… ${context.childCount - context.childPreview.length} more)`);
    }
    lines.push("");
    if (context.defaultNote) {
      lines.push(`Heuristic prior (override if you disagree): ${context.defaultNote}`);
      lines.push("");
    }
  } else if (context?.excerpt) {
    lines.push("Artifact excerpt:");
    lines.push("```");
    lines.push(context.excerpt.slice(0, 1500));
    lines.push("```");
    lines.push("");
  }
  lines.push(SCHEMA);
  return lines.join("\n");
}
