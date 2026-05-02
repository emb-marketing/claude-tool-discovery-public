/**
 * Interactive flow — pure-data tests.
 *
 * No network, no LLM, no readline. Uses the scripted prompter from
 * src/interactive/prompt.js to feed answers in order.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { createScriptedPrompt } from "../src/interactive/prompt.js";
import { mapDecisionsToStep } from "../src/interactive/index.js";
import { newPlan, addStep, renderPlan, stepHeadline } from "../src/interactive/plan.js";
import { previewStep } from "../src/implement/index.js";
import { buildVpsPayload } from "../src/implement/vps-queue.js";

function ev(overrides = {}) {
  return {
    kind: "github",
    url: "https://github.com/foo/bar",
    name: "bar",
    whatItIs: "A skill for parsing receipts",
    whatItDoes: "Reads receipts and extracts line items.",
    summary: "x",
    runtimeShape: "local-cli",
    rationale: "tied to local IDE",
    qualityFlags: [],
    confidence: 1.0,
    route: "local",
    routeReason: "tied to local IDE",
    ...overrides,
  };
}

test("scripted prompt: choose returns the picked option", async () => {
  const p = createScriptedPrompt(["2"]);
  const r = await p.choose("?", [{ value: "a", label: "A" }, { value: "b", label: "B" }]);
  assert.equal(r.value, "b");
});

test("scripted prompt: yesNo defaults", async () => {
  const p = createScriptedPrompt(["y", "n"]);
  assert.equal(await p.yesNo("?"), true);
  assert.equal(await p.yesNo("?"), false);
});

test("scripted prompt: freeText with default fallback", async () => {
  const p = createScriptedPrompt(["", "custom"]);
  assert.equal(await p.freeText("?", "fallback"), "fallback");
  assert.equal(await p.freeText("?"), "custom");
});

test("mapDecisionsToStep: proceed=false → skip", () => {
  const step = mapDecisionsToStep(ev(), { proceed: false });
  assert.equal(step.action, "skip");
});

test("mapDecisionsToStep: route override 'skip' → skip", () => {
  const step = mapDecisionsToStep(ev(), {
    proceed: true,
    "route-override": "skip",
  });
  assert.equal(step.action, "skip");
});

test("mapDecisionsToStep: 'keep recommendation (local)' preserves local route", () => {
  const step = mapDecisionsToStep(ev({ route: "local" }), {
    proceed: true,
    "route-override": "keep recommendation (local)",
  });
  assert.equal(step.action, "install-local-skill");
});

test("mapDecisionsToStep: github + local + global scope", () => {
  const step = mapDecisionsToStep(ev({ route: "local" }), {
    proceed: true,
    scope: "global (~/.claude/skills/)",
    "skill-name": "receipts",
  });
  assert.equal(step.action, "install-local-skill");
  assert.equal(step.payload.scope, "global");
  assert.equal(step.payload.skillName, "receipts");
  assert.match(step.target, /\.claude\/skills\/receipts$/);
  assert.equal(step.requiresConfirmation, true);
});

test("mapDecisionsToStep: github + local + per-project scope", () => {
  const step = mapDecisionsToStep(ev({ route: "local" }), {
    proceed: true,
    scope: "per-project",
    "skill-name": "receipts",
    "project-dir": "/Users/me/projects/my-app",
  });
  assert.equal(step.payload.scope, "project");
  assert.match(step.target, /my-app\/\.claude\/skills\/receipts$/);
});

test("mapDecisionsToStep: mcp candidate routes to add-mcp-entry-local", () => {
  const step = mapDecisionsToStep(
    ev({ kind: "mcp-server", route: "local", url: "https://github.com/foo/mcp" }),
    {
      proceed: true,
      "mcp-target": "current project's .mcp.json",
      "skill-name": "foo-mcp",
    }
  );
  assert.equal(step.action, "add-mcp-entry-local");
  assert.equal(step.payload.scope, "project");
  assert.equal(step.payload.name, "foo-mcp");
});

test("mapDecisionsToStep: vps route → queue-vps-install", () => {
  const step = mapDecisionsToStep(ev({ route: "vps" }), {
    proceed: true,
    "skill-name": "headless-thing",
  });
  assert.equal(step.action, "queue-vps-install");
  assert.equal(step.requiresConfirmation, false);
});

test("mapDecisionsToStep: npm candidate → npm-install-local", () => {
  const step = mapDecisionsToStep(
    ev({ kind: "npm", url: "https://www.npmjs.com/package/x", route: "local" }),
    {
      proceed: true,
      "project-dir": "/Users/me/projects/p",
    }
  );
  assert.equal(step.action, "npm-install-local");
  assert.equal(step.payload.projectDir, "/Users/me/projects/p");
});

test("plan rendering: empty plan", () => {
  const plan = newPlan({ inputUrl: "https://x", mode: "direct" });
  const md = renderPlan(plan);
  assert.match(md, /No steps to execute/);
});

test("plan rendering: includes summary table and per-step block", () => {
  const plan = newPlan({ inputUrl: "https://x", mode: "direct" });
  addStep(plan, {
    candidate: ev(),
    action: "install-local-skill",
    target: "/x",
    payload: { scope: "global", skillName: "y", sourceUrl: "https://github.com/foo/bar" },
    requiresConfirmation: true,
    preview: "git clone …",
    decisions: { "skill-name": "y" },
  });
  const md = renderPlan(plan);
  assert.match(md, /Implementation Plan/);
  assert.match(md, /## Summary/);
  assert.match(md, /Install Claude skill \(local Mac\)/);
  assert.match(md, /Confirmation required at execution time/);
});

test("stepHeadline shows 1-indexed total", () => {
  const s = stepHeadline(
    { action: "install-local-skill", candidate: ev() },
    0,
    3
  );
  assert.match(s, /^Step 1\/3: Install Claude skill/);
});

test("previewStep returns 'Skip' for skip steps", () => {
  assert.equal(previewStep({ action: "skip" }), "Skip (no action).");
});

test("buildVpsPayload: github candidate produces git-clone action", () => {
  const step = {
    candidate: ev({ kind: "github", url: "https://github.com/foo/bar", name: "bar" }),
    decisions: { "skill-name": "bar" },
    payload: {},
    preview: "queue install of bar",
  };
  const payload = buildVpsPayload(step);
  assert.equal(payload.schemaVersion, "1");
  assert.equal(payload.kind, "install-vps-skill");
  assert.equal(payload.actions.length, 1);
  assert.equal(payload.actions[0].type, "git-clone");
  assert.match(payload.actions[0].target, /^~\/\.claude\/skills\/bar\/$/);
  assert.match(payload.originator, /^claude-tool-discovery@/);
});

test("buildVpsPayload: mcp candidate produces mcp-add action", () => {
  const step = {
    candidate: ev({
      kind: "mcp-server",
      url: "https://example.com/mcp",
      name: "exmcp",
    }),
    decisions: { "skill-name": "exmcp", "mcp-target": "global" },
    payload: { mcpEntry: { command: "node", args: ["server.js"] } },
    preview: "queue mcp add",
  };
  const payload = buildVpsPayload(step);
  assert.equal(payload.kind, "install-vps-mcp");
  assert.equal(payload.actions[0].type, "mcp-add");
  assert.equal(payload.actions[0].name, "exmcp");
  assert.equal(payload.actions[0].entry.command, "node");
});
