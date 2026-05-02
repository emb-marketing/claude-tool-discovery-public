/**
 * LLM-driven adaptive question generator.
 *
 * For each evaluated candidate, asks Claude to produce 1-4 follow-up
 * questions tailored to the candidate's kind, runtime shape, and
 * environment metadata. The questions surface the choices the user
 * actually needs to make — install scope, skill name override, env-var
 * placeholders, conflicts with what's already installed, etc.
 *
 * Output schema (Claude returns JSON):
 *
 *   {
 *     "questions": [
 *       {
 *         "id": "install-scope",
 *         "question": "Install as global or per-project skill?",
 *         "kind": "choice" | "yesno" | "text",
 *         "options"?: ["global", "per-project"],     // for "choice"
 *         "default"?: "global"                       // for any kind
 *       },
 *       ...
 *     ]
 *   }
 *
 * The orchestrator translates each question into a prompt call and
 * collects the answers into a `decisions` map keyed by question id.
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
  "You design follow-up questions for a CLI that interactively installs Claude Code skills, MCP servers, and developer tools.",
  "Given an evaluated candidate, output the smallest set of questions needed to fully specify the install plan.",
  "Output ONLY JSON, no prose.",
].join(" ");

/**
 * Default fallback questions used when the LLM call fails. Keeps the
 * interactive flow functional even without network / API key.
 *
 * Question shape adapts to the audit finding's `artifactKind` so a
 * directory-scoped finding asks "pull this dir?" rather than the
 * skill-scoped "install this candidate?".
 *
 * @param {object} candidate
 * @param {object} [finding] — optional audit finding for finding-scoped questions
 * @returns {Array}
 */
function defaultQuestions(candidate, finding) {
  const route = candidate.route || "both";

  // Directory-scoped: the user is deciding what to do with a top-level
  // dir (examples/, cookbooks/) inside a non-installable repo. The
  // expected answer is usually "skip + cherry-pick by hand later".
  if (finding?.artifactKind === "directory") {
    return [
      {
        id: "proceed",
        question: `Pull \`${finding.pathInRepo || finding.name}/\` from ${candidate.url}?`,
        kind: "yesno",
        default: false,
      },
      {
        id: "dir-action",
        question: `What to do with \`${finding.name}/\`?`,
        kind: "choice",
        options: [
          "skip — I'll cherry-pick by hand if needed",
          "git-clone the whole repo to ~/projects/",
        ],
        default: "skip — I'll cherry-pick by hand if needed",
      },
    ];
  }

  const qs = [
    {
      id: "proceed",
      question: `Install this candidate?`,
      kind: "yesno",
      default: route !== "skip",
    },
    {
      id: "route-override",
      question: `Override recommended route?`,
      kind: "choice",
      options: [
        `keep recommendation (${route})`,
        "local",
        "skip",
      ],
      default: `keep recommendation (${route})`,
    },
  ];
  if (candidate.kind === "github" || candidate.kind === "anthropic-skill") {
    qs.push({
      id: "scope",
      question: "Install scope",
      kind: "choice",
      options: ["global (~/.claude/skills/)", "per-project"],
      default: "global (~/.claude/skills/)",
    });
    qs.push({
      id: "skill-name",
      question: "Skill name",
      kind: "text",
      default:
        finding?.name?.toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
        candidate.name?.toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
        "",
    });
  }
  if (candidate.kind === "mcp-server") {
    qs.push({
      id: "mcp-target",
      question: "Add MCP entry to which file?",
      kind: "choice",
      options: ["~/.mcp.json (global)", "current project's .mcp.json"],
      default: "current project's .mcp.json",
    });
  }
  return qs;
}

/**
 * Ask Claude to design questions for this candidate+finding. Falls back
 * to `defaultQuestions` on any error or schema mismatch.
 *
 * The finding parameter (added in v0.3) lets us specialize questions per
 * artifact in a multi-artifact repo — without it, every Q&A turn for a
 * monorepo would ask the same generic candidate-level questions.
 *
 * @param {object} candidate — a routed evaluation
 * @param {object} [finding] — optional audit finding (artifactKind, name, pathInRepo)
 * @returns {Promise<Array>}  — list of question descriptors
 */
export async function generateQuestions(candidate, finding) {
  if (!config.anthropicApiKey) return defaultQuestions(candidate, finding);

  const cacheKey = JSON.stringify({
    url: candidate.url,
    kind: candidate.kind,
    runtimeShape: candidate.runtimeShape,
    flags: candidate.qualityFlags || [],
    artifactKind: finding?.artifactKind || null,
    pathInRepo: finding?.pathInRepo || null,
  });

  return withCache("interactive-q", cacheKey, config.cacheTtl.githubMeta, async () => {
    try {
      const resp = await client().messages.create({
        model: config.evaluatorModel,
        max_tokens: 800,
        system: SYSTEM,
        messages: [
          {
            role: "user",
            content: buildPrompt(candidate, finding),
          },
        ],
      });
      const text = resp.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) return defaultQuestions(candidate, finding);
      const parsed = JSON.parse(m[0]);
      const list = Array.isArray(parsed.questions) ? parsed.questions : null;
      if (!list || list.length === 0) return defaultQuestions(candidate, finding);

      // Validate / normalize each question.
      const valid = list
        .filter((q) => q && typeof q.id === "string" && typeof q.question === "string")
        .map((q) => ({
          id: q.id,
          question: q.question,
          kind: ["choice", "yesno", "text"].includes(q.kind) ? q.kind : "text",
          options: Array.isArray(q.options) ? q.options.slice(0, 6) : undefined,
          default: q.default ?? null,
        }))
        .slice(0, 4);

      return valid.length > 0 ? valid : defaultQuestions(candidate, finding);
    } catch {
      return defaultQuestions(candidate, finding);
    }
  });
}

function buildPrompt(c, finding) {
  const lines = [
    `Candidate evaluation:`,
    `  - URL: ${c.url}`,
    `  - Kind: ${c.kind}`,
    `  - Name: ${c.name || c.whatItIs || "(unknown)"}`,
    `  - What it does: ${c.whatItDoes || "(unknown)"}`,
    `  - Recommended route: ${c.route}`,
    `  - Reasoning: ${c.routeReason || "(none)"}`,
    `  - Quality flags: ${(c.qualityFlags || []).join(", ") || "(none)"}`,
    `  - Confidence: ${(c.confidence ?? 1).toFixed(2)}`,
    ``,
  ];

  if (finding) {
    lines.push(`Audit finding (the specific thing the user is deciding about):`);
    lines.push(`  - artifactKind: ${finding.artifactKind}`);
    lines.push(`  - name: ${finding.name}`);
    lines.push(`  - pathInRepo: ${finding.pathInRepo || "(repo root)"}`);
    lines.push(`  - audit recommendation: ${finding.recommendation} (confidence ${(finding.confidence ?? 0).toFixed(2)})`);
    if (finding.rationale?.summary) {
      lines.push(`  - audit summary: ${finding.rationale.summary}`);
    }
    lines.push(``);
    if (finding.artifactKind === "directory") {
      lines.push(
        `This is a top-level directory inside the repo, not a Claude-Code-shaped artifact. Tailor questions to "should we pull this directory in, and how" — not to "install this skill".`
      );
      lines.push(``);
    }
  }

  lines.push(
    `Generate 1-4 follow-up questions to fully specify the install plan. Always include a "proceed" yes/no question first. Add a "scope" question only if the install location is genuinely ambiguous (e.g., a Claude skill that could be global or per-project).`
  );
  lines.push(``);
  lines.push(`Output JSON of the form:`);
  lines.push(`{`);
  lines.push(`  "questions": [`);
  lines.push(
    `    { "id": "<short-kebab-id>", "question": "<question text>", "kind": "choice"|"yesno"|"text", "options": [...], "default": "..." }`
  );
  lines.push(`  ]`);
  lines.push(`}`);
  lines.push(``);
  lines.push(`Hard rules:`);
  lines.push(`- "id" must be unique within the list.`);
  lines.push(`- "options" required only for kind=choice, 2-4 items.`);
  lines.push(`- Never ask for credentials or env-var values — those go in .env directly.`);
  lines.push(
    `- Don't ask about the route if the user has already accepted the recommendation; only ask if there's genuine ambiguity.`
  );
  return lines.join("\n");
}
