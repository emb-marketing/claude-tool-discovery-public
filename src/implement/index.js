/**
 * Executor dispatcher.
 *
 * Maps step.action → executor module. Each executor returns
 * `{ ok: boolean, target?: string, reason?: string, ... }`.
 *
 * The orchestrator iterates plan.steps, calls executeStep, collects
 * outcomes, and decides whether to continue on failure or abort.
 */

import { confirmOrAbort } from "./safety.js";
import { previewLocalSkill, executeLocalSkill } from "./local-skill.js";
import { previewLocalMcp, executeLocalMcp } from "./local-mcp.js";
import { previewLocalNpm, executeLocalNpm } from "./local-npm.js";
import { previewLocalGh, executeLocalGh } from "./local-gh.js";
import { previewVpsQueue, executeVpsQueue } from "./vps-queue.js";

const EXECUTORS = {
  "install-local-skill":   executeLocalSkill,
  "add-mcp-entry-local":   executeLocalMcp,
  "add-mcp-entry-global":  executeLocalMcp,
  "npm-install-local":     executeLocalNpm,
  "git-clone-local":       executeLocalGh,
  "queue-vps-install":     executeVpsQueue,
};

const PREVIEWS = {
  "install-local-skill":   previewLocalSkill,
  "add-mcp-entry-local":   previewLocalMcp,
  "add-mcp-entry-global":  previewLocalMcp,
  "npm-install-local":     previewLocalNpm,
  "git-clone-local":       previewLocalGh,
  "queue-vps-install":     previewVpsQueue,
};

/**
 * Compute a one-line preview for a plan step. Used when building the
 * approval screen.
 */
export function previewStep(step) {
  if (step.action === "skip") return "Skip (no action).";
  const fn = PREVIEWS[step.action];
  if (!fn) return `(unknown action: ${step.action})`;
  try {
    return fn(step.payload || {});
  } catch (err) {
    return `(preview unavailable: ${err.message})`;
  }
}

/**
 * Execute a single step. Honors `step.requiresConfirmation` and bubbles
 * up either a success result or `{ ok: false, reason }`.
 */
export async function executeStep(step, ctx) {
  if (step.action === "skip") {
    return { ok: true, skipped: true };
  }
  const fn = EXECUTORS[step.action];
  if (!fn) {
    return { ok: false, reason: `unknown action: ${step.action}` };
  }

  const proceed = await confirmOrAbort(
    ctx.prompter,
    step.preview || step.action,
    step.requiresConfirmation
  );
  if (!proceed) {
    return { ok: false, reason: "user-declined-confirmation" };
  }

  return fn(step, ctx);
}

/**
 * Iterate the whole plan. On failure, ask whether to continue (interactive)
 * or abort (non-interactive). Returns a results array parallel to plan.steps.
 */
export async function executePlan(plan, ctx) {
  const { prompter } = ctx;
  const results = [];
  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    process.stdout.write(`\n[${i + 1}/${plan.steps.length}] ${step.preview || step.action}\n`);
    let res;
    try {
      res = await executeStep(step, ctx);
    } catch (err) {
      res = { ok: false, reason: err.message };
    }
    results.push({ stepId: step.id, ...res });
    if (res.ok) {
      const tag = res.skipped ? "skipped" : res.noop ? "no-op" : "ok";
      process.stdout.write(`  ✔ ${tag}${res.target ? ` (${res.target})` : ""}\n`);
      if (res.warning) process.stdout.write(`    ⚠ ${res.warning}\n`);
    } else {
      process.stdout.write(`  ✗ ${res.reason}\n`);
      if (i < plan.steps.length - 1) {
        const cont = prompter
          ? await prompter.yesNo("Continue with remaining steps?", false)
          : false;
        if (!cont) {
          process.stdout.write(`Aborting; ${plan.steps.length - i - 1} step(s) skipped.\n`);
          break;
        }
      }
    }
  }
  return results;
}
