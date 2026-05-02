/**
 * Interactive orchestrator. Walks the user through:
 *
 *   1. Per-candidate Q&A (LLM-generated questions)
 *   2. Plan assembly (Q&A answers → concrete step + payload)
 *   3. Single approval screen (Approve / Revise / Cancel)
 *   4. Execution with per-step progress + on-failure prompt
 *   5. Final report write (renderPlan + outcomes)
 *
 * The pure-data pieces (mapDecisionsToStep) are exported so tests can
 * exercise them without spinning up readline or hitting the LLM.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

import { config } from "../config.js";
import { generateQuestions } from "./questions.js";
import { newPlan, addStep, renderPlan } from "./plan.js";
import { approvePlan } from "./approve.js";
import { executePlan, previewStep } from "../implement/index.js";
import { redact, looksRedacted } from "../report/redact.js";
import { deterministicFinding } from "../audit/finding.js";

/**
 * Decide which executor a routed candidate maps to, given the user's
 * Q&A answers. Returns a Step ready to be added to the plan.
 *
 * Pure function — no I/O. Easy to unit-test.
 */
export function mapDecisionsToStep(candidate, decisions) {
  const proceed = decisions.proceed !== false;
  const route = decisions["route-override"] || candidate.route;
  // "keep recommendation (X)" → use X
  const m = String(route).match(/keep recommendation \(([^)]+)\)/);
  const finalRoute = m ? m[1] : route;

  if (!proceed || finalRoute === "skip") {
    return {
      candidate,
      decisions,
      action: "skip",
      target: null,
      payload: {},
      requiresConfirmation: false,
      preview: "Skip (no action).",
    };
  }

  // Helpers --------------------------------------------------------
  const skillName =
    decisions["skill-name"] ||
    (candidate.name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
    "candidate";
  const scopeRaw = decisions.scope || "global (~/.claude/skills/)";
  const scope = scopeRaw.includes("global") ? "global" : "project";
  const projectDir = decisions["project-dir"] || join(homedir(), "projects");

  // Local paths ---------------------------------------------------
  if (finalRoute === "local" || finalRoute === "both") {
    if (candidate.kind === "github" || candidate.kind === "anthropic-skill") {
      const payload = {
        scope,
        skillName,
        projectDir: scope === "project" ? projectDir : undefined,
        sourceUrl: candidate.url,
      };
      return {
        candidate,
        decisions,
        action: "install-local-skill",
        target:
          scope === "global"
            ? join(homedir(), ".claude", "skills", skillName)
            : join(projectDir, ".claude", "skills", skillName),
        payload,
        requiresConfirmation: true,
        preview: `git clone ${candidate.url} → ${
          scope === "global"
            ? `~/.claude/skills/${skillName}`
            : `${projectDir}/.claude/skills/${skillName}`
        }`,
      };
    }

    if (candidate.kind === "mcp-server") {
      const mcpScope = decisions["mcp-target"]?.includes("global")
        ? "global"
        : "project";
      return {
        candidate,
        decisions,
        action: mcpScope === "global" ? "add-mcp-entry-global" : "add-mcp-entry-local",
        target:
          mcpScope === "global"
            ? join(homedir(), ".mcp.json")
            : join(projectDir, ".mcp.json"),
        payload: {
          scope: mcpScope,
          name: skillName,
          entry: { command: "node", args: [candidate.url] },
          projectDir: mcpScope === "project" ? projectDir : undefined,
        },
        requiresConfirmation: true,
        preview: `Add MCP "${skillName}" → ${
          mcpScope === "global" ? "~/.mcp.json" : `${projectDir}/.mcp.json`
        }`,
      };
    }

    if (candidate.kind === "npm") {
      const pkg = candidate.metadata?.pkg || candidate.name;
      return {
        candidate,
        decisions,
        action: "npm-install-local",
        target: projectDir,
        payload: { pkg, projectDir },
        requiresConfirmation: true,
        preview: `npm install ${pkg} (in ${projectDir})`,
      };
    }
  }

  // Internal remote-queue path -----------------------------------
  if (finalRoute === "vps") {
    return {
      candidate,
      decisions,
      action: "queue-vps-install",
      target: "Remote install queue",
      payload: {},
      requiresConfirmation: false,
      preview: `Queue remote install of ${skillName}`,
    };
  }

  // "both" but kind not handled above → default to local skill clone
  return {
    candidate,
    decisions,
    action: "install-local-skill",
    target: join(homedir(), ".claude", "skills", skillName),
    payload: {
      scope: "global",
      skillName,
      sourceUrl: candidate.url,
    },
    requiresConfirmation: true,
    preview: `git clone ${candidate.url} → ~/.claude/skills/${skillName}`,
  };
}

/**
 * Build a Step directly from an audit finding's suggestedAction, with no
 * Q&A. Used when the audit's confidence ≥ askThreshold and the
 * recommendation is "implement" or "skip" (i.e. no human input needed).
 *
 * Falls back to defaults so the result is always a valid Step.
 */
export function stepFromFinding(candidate, finding) {
  const action = finding.suggestedAction?.action || "skip";
  const payload = finding.suggestedAction?.payload || {};

  if (action === "skip" || finding.recommendation === "skip") {
    return {
      candidate,
      finding,
      decisions: { proceed: false, "audit-auto": true },
      action: "skip",
      target: null,
      payload: {},
      requiresConfirmation: false,
      preview: `Skip — ${finding.rationale?.summary || finding.name}`,
      rationale: finding.rationale,
    };
  }

  // For installable actions, derive a sensible target string. We rely on
  // the executor's previewStep for the human-readable preview.
  const skillName =
    payload.skillName ||
    payload.name ||
    (finding.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
    "candidate";

  let target = null;
  if (action === "install-local-skill") {
    target =
      payload.scope === "project"
        ? `${payload.projectDir || join(homedir(), "projects")}/.claude/skills/${skillName}`
        : join(homedir(), ".claude", "skills", skillName);
  } else if (action === "add-mcp-entry-global") {
    target = join(homedir(), ".mcp.json");
  } else if (action === "add-mcp-entry-local") {
    target = `${payload.projectDir || join(homedir(), "projects")}/.mcp.json`;
  } else if (action === "npm-install-local") {
    target = payload.projectDir || join(homedir(), "projects");
  } else if (action === "queue-vps-install") {
    target = "Remote install queue";
  }

  return {
    candidate,
    finding,
    decisions: { proceed: true, "audit-auto": true },
    action,
    target,
    payload,
    requiresConfirmation: action !== "queue-vps-install",
    preview: `${action} — ${finding.rationale?.summary || finding.name}`,
    rationale: finding.rationale,
  };
}

function shouldAskQuestions(finding) {
  const threshold = config.audit?.askThreshold ?? 0.8;
  if (finding.recommendation === "ambiguous") return true;
  if ((finding.confidence ?? 0) < threshold) return true;
  return false;
}

/**
 * Ask the user every question for a candidate+finding pair, return a
 * decisions map. Questions are finding-scoped — for a multi-artifact repo
 * each finding gets its own Q&A turn, so the user's answers about one
 * directory don't override the audit's confident decision about another.
 */
async function askQuestionsFor(candidate, finding, prompter) {
  const questions = await generateQuestions(candidate, finding);
  const decisions = {};
  for (const q of questions) {
    if (q.kind === "yesno") {
      decisions[q.id] = await prompter.yesNo(q.question, q.default ?? false);
    } else if (q.kind === "choice") {
      const opts = (q.options || []).map((o) =>
        typeof o === "string" ? { label: o, value: o } : o
      );
      if (opts.length < 2) {
        decisions[q.id] = q.default ?? null;
        continue;
      }
      const picked = await prompter.choose(q.question, opts);
      decisions[q.id] = picked.value ?? picked.label;
    } else {
      decisions[q.id] = await prompter.freeText(q.question, q.default ?? "");
    }
  }
  return decisions;
}

/**
 * Build a Step from an audit finding, then layer the user's Q&A answers
 * on top. Anchors on `finding.suggestedAction` so per-finding
 * recommendations survive — answers can override skill-name / scope /
 * project-dir, or flip to skip via `proceed: false`.
 *
 * Replaces the old code path where ambiguous findings were rebuilt with
 * `mapDecisionsToStep(candidate, …)`, which dropped the per-finding
 * rationale and routed everything through `candidate.route`.
 */
export function stepFromFindingWithDecisions(candidate, finding, decisions = {}) {
  // Explicit "don't proceed" → skip step (rationale preserved).
  if (decisions.proceed === false) {
    return {
      candidate,
      finding,
      decisions,
      action: "skip",
      target: null,
      payload: {},
      requiresConfirmation: false,
      preview: `Skip — ${finding.rationale?.summary || finding.name}`,
      rationale: finding.rationale,
    };
  }

  // Route override is a strong signal — the user wants different routing
  // than the audit chose. Defer to the existing candidate-level mapper
  // for that case, but keep the finding's rationale attached.
  const routeRaw = decisions["route-override"];
  const overrideRequested =
    routeRaw && routeRaw !== `keep recommendation (${candidate.route})`;
  if (overrideRequested) {
    const overridden = mapDecisionsToStep(candidate, decisions);
    return { ...overridden, finding, rationale: finding.rationale };
  }

  // Default path: anchor on the finding's suggestedAction; layer optional
  // overrides onto the payload.
  const baseStep = stepFromFinding(candidate, finding);
  const merged = {
    ...baseStep,
    decisions: { ...(baseStep.decisions || {}), ...decisions },
    rationale: finding.rationale,
  };
  if (baseStep.action === "skip") return merged;

  const payload = { ...(baseStep.payload || {}) };
  if (decisions["skill-name"]) {
    if (payload.skillName !== undefined) payload.skillName = decisions["skill-name"];
    if (payload.name !== undefined) payload.name = decisions["skill-name"];
  }
  if (decisions.scope && payload.scope !== undefined) {
    payload.scope = String(decisions.scope).includes("global") ? "global" : "project";
  }
  if (decisions["project-dir"] && payload.projectDir !== undefined) {
    payload.projectDir = decisions["project-dir"];
  }
  merged.payload = payload;
  return merged;
}

/**
 * Build a plan from a list of evaluations + a prompter.
 *
 * Each evaluation contributes 1..N AuditFinding entries (set by
 * src/audit/index.js); each finding becomes one Step. The Q&A step is
 * gated on the finding's recommendation/confidence — we only ask when
 * the audit itself is uncertain ("ambiguous" or confidence below
 * config.audit.askThreshold). Confident findings auto-build their Step
 * from the audit's suggestedAction.
 *
 * This preserves backward compatibility: evaluations without an
 * `auditFindings` array (e.g. legacy callers, IG path before audit was
 * wired in) get a synthesized whole-repo finding so the loop runs the
 * same way.
 */
export async function buildPlan({ inputUrl, mode, evaluations, prompter }) {
  const plan = newPlan({ inputUrl, mode });
  for (const candidate of evaluations) {
    process.stdout.write(
      `\n— Candidate: ${candidate.whatItIs || candidate.name || candidate.url}\n`
    );
    process.stdout.write(`  Route (recommended): ${candidate.route}\n`);
    process.stdout.write(`  ${candidate.routeReason || ""}\n`);

    const findings =
      Array.isArray(candidate.auditFindings) && candidate.auditFindings.length > 0
        ? candidate.auditFindings
        : [deterministicFinding(candidate)];

    for (const finding of findings) {
      const headline =
        `${finding.artifactKind}: ${finding.name}` +
        (finding.pathInRepo ? ` (${finding.pathInRepo})` : "");
      process.stdout.write(`\n  · ${headline}\n`);
      if (finding.rationale?.summary) {
        process.stdout.write(`    ${finding.rationale.summary}\n`);
      }

      let step;
      if (shouldAskQuestions(finding)) {
        // Ambiguous or low-confidence — Q&A is finding-scoped so each
        // artifact's recommendation/rationale stays distinct.
        const decisions = await askQuestionsFor(candidate, finding, prompter);
        step = stepFromFindingWithDecisions(candidate, finding, decisions);
      } else {
        // Confident finding — auto-build the step from suggestedAction.
        const conf = (finding.confidence ?? 1).toFixed(2);
        process.stdout.write(
          `    ✓ Auto-decided: ${finding.recommendation} (confidence ${conf})\n`
        );
        step = stepFromFinding(candidate, finding);
      }
      step.preview = previewStep(step) || step.preview;
      addStep(plan, step);
    }
  }
  return plan;
}

/**
 * End-to-end interactive flow. The library entrypoint
 * `discoverFromUrl(..., { interactive: true })` calls this after the
 * pipeline has produced routed evaluations.
 */
export async function runInteractive({ inputUrl, mode, evaluations, prompter }) {
  const plan = await buildPlan({ inputUrl, mode, evaluations, prompter });
  const { decision } = await approvePlan(plan, { prompter });
  if (decision !== "approved") {
    process.stdout.write(`\nCancelled. Nothing changed.\n`);
    return { decision, plan, results: [] };
  }
  const results = await executePlan(plan, { prompter });
  const reportPath = await persistInteractiveReport({ plan, results });
  process.stdout.write(`\nReport written: ${reportPath}\n`);
  return { decision, plan, results, reportPath };
}

async function persistInteractiveReport({ plan, results }) {
  const date = new Date().toISOString().slice(0, 10);
  const slug =
    plan.inputUrl
      .replace(/^https?:\/\//, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "report";

  const path = join(config.reportDir, `${slug}-${date}.md`);
  await mkdir(config.reportDir, { recursive: true });

  const body = [
    renderPlan(plan),
    "",
    `## Execution results`,
    "",
    ...results.map((r, i) => {
      const tag = r.ok
        ? r.skipped
          ? "skipped"
          : r.noop
            ? "no-op"
            : "ok"
        : "failed";
      return `- Step ${i + 1}: **${tag}** ${r.target ? `(${r.target})` : ""}${
        r.reason ? ` — ${r.reason}` : ""
      }${r.warning ? `\n  - ⚠ ${r.warning}` : ""}`;
    }),
    "",
    `_Generated by claude-tool-discovery v0.4 — interactive mode._`,
  ].join("\n");

  const safe = redact(body);
  if (!looksRedacted(safe)) {
    throw new Error("Redaction sanity check failed; refusing to write report.");
  }
  await writeFile(path, safe, "utf8");
  return path;
}
