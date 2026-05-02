/**
 * Integration test for buildPlan + audit findings.
 *
 * Verifies:
 *   - One finding per evaluation produces one Step (no Q&A) when the
 *     finding is high-confidence.
 *   - Multiple findings per evaluation produce multiple Steps.
 *   - Low-confidence / ambiguous findings still trigger Q&A via the
 *     scripted prompter.
 *   - The plan renderer surfaces rationale (Why implement / Why skip).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { createScriptedPrompt } from "../src/interactive/prompt.js";
import { buildPlan, stepFromFinding } from "../src/interactive/index.js";
import { renderPlan } from "../src/interactive/plan.js";

const baseCandidate = {
  kind: "github",
  url: "https://github.com/foo/bar",
  name: "bar",
  whatItIs: "A skill bundle",
  whatItDoes: "Bundles two skills",
  route: "local",
  routeReason: "Mac-fit",
  qualityFlags: [],
  confidence: 1.0,
  provenance: { license: "MIT" },
};

function highConfFinding(overrides = {}) {
  return {
    id: overrides.id || "skills/foo",
    artifactKind: "skill",
    name: overrides.name || "foo",
    pathInRepo: overrides.pathInRepo || "skills/foo",
    recommendation: "implement",
    confidence: 0.95,
    rationale: {
      summary: "Has SKILL.md, MIT licensed, recent activity.",
      pros: ["Well-formed SKILL.md", "MIT license"],
      cons: [],
      notes: [],
    },
    suggestedAction: {
      action: "install-local-skill",
      payload: {
        scope: "global",
        skillName: overrides.name || "foo",
        sourceUrl: baseCandidate.url,
      },
    },
    ...overrides,
  };
}

test("stepFromFinding: implement → install-local-skill with rationale", () => {
  const step = stepFromFinding(baseCandidate, highConfFinding());
  assert.equal(step.action, "install-local-skill");
  assert.equal(step.decisions["audit-auto"], true);
  assert.equal(step.payload.skillName, "foo");
  assert.match(step.rationale.summary, /MIT/);
  assert.equal(step.requiresConfirmation, true);
});

test("stepFromFinding: skip → skip step, no confirmation", () => {
  const f = highConfFinding({ recommendation: "skip", suggestedAction: { action: "skip", payload: {} } });
  const step = stepFromFinding(baseCandidate, f);
  assert.equal(step.action, "skip");
  assert.equal(step.requiresConfirmation, false);
});

test("buildPlan: high-confidence finding produces auto step (no prompts)", async () => {
  const prompter = createScriptedPrompt([]); // should never be called
  const candidate = { ...baseCandidate, auditFindings: [highConfFinding()] };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].action, "install-local-skill");
  assert.equal(plan.steps[0].decisions["audit-auto"], true);
});

test("buildPlan: multi-finding repo emits one step per finding", async () => {
  const prompter = createScriptedPrompt([]);
  const candidate = {
    ...baseCandidate,
    auditFindings: [
      highConfFinding({ id: "skills/a", name: "a", pathInRepo: "skills/a" }),
      highConfFinding({ id: "skills/b", name: "b", pathInRepo: "skills/b" }),
    ],
  };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].finding.name, "a");
  assert.equal(plan.steps[1].finding.name, "b");
});

test("buildPlan: ambiguous finding triggers Q&A flow but keeps per-finding rationale", async () => {
  // The fallback question set asks proceed, route-override, scope, skill-name.
  // Script answers: y, keep recommendation (local), global, my-name.
  const prompter = createScriptedPrompt([
    "y",
    "1",
    "1",
    "my-name",
  ]);
  const ambiguous = highConfFinding({
    recommendation: "ambiguous",
    confidence: 0.5,
  });
  const candidate = { ...baseCandidate, auditFindings: [ambiguous] };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  assert.equal(plan.steps.length, 1);
  const step = plan.steps[0];
  // The Q&A path now anchors on the finding's suggestedAction so the
  // per-finding rationale survives — that's the v0.3 bug fix.
  assert.equal(step.action, "install-local-skill");
  assert.ok(step.rationale, "rationale must be attached after Q&A");
  assert.match(step.rationale.summary, /MIT/);
  // User's answer overrides the default skill-name.
  assert.equal(step.payload.skillName, "my-name");
  assert.equal(step.decisions["skill-name"], "my-name");
});

test("buildPlan: route override in Q&A re-routes via mapDecisionsToStep but keeps rationale", async () => {
  // The fallback question set asks proceed, route-override, scope, skill-name.
  // Pick proceed=y, route-override=skip (option 3), then run out the rest.
  const prompter = createScriptedPrompt(["y", "3", "1", "skip-x"]);
  const ambiguous = highConfFinding({
    recommendation: "ambiguous",
    confidence: 0.5,
  });
  const candidate = { ...baseCandidate, auditFindings: [ambiguous] };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  // Even after a route override, the finding's rationale must be carried
  // onto the resulting step.
  assert.ok(plan.steps[0].rationale);
  assert.match(plan.steps[0].rationale.summary, /MIT/);
});

test("buildPlan: multi-finding repo with mixed confidence keeps per-finding rationale on each step", async () => {
  // 2 high-confidence findings (auto, no prompts) + 1 ambiguous (Q&A:
  // proceed=n, then run out the rest of the question set).
  const prompter = createScriptedPrompt(["n", "1", "1", "c"]);
  const candidate = {
    ...baseCandidate,
    auditFindings: [
      highConfFinding({
        id: "skills/a",
        name: "a",
        pathInRepo: "skills/a",
        rationale: {
          summary: "skill A rationale",
          pros: ["A-pro"],
          cons: [],
          notes: [],
        },
      }),
      highConfFinding({
        id: "skills/b",
        name: "b",
        pathInRepo: "skills/b",
        rationale: {
          summary: "skill B rationale",
          pros: ["B-pro"],
          cons: [],
          notes: [],
        },
      }),
      highConfFinding({
        id: "skills/c",
        name: "c",
        pathInRepo: "skills/c",
        recommendation: "ambiguous",
        confidence: 0.5,
        rationale: {
          summary: "skill C rationale",
          pros: [],
          cons: ["unsure"],
          notes: [],
        },
      }),
    ],
  };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  assert.equal(plan.steps.length, 3);
  // Each step carries its own finding's rationale — no collapse.
  assert.match(plan.steps[0].rationale.summary, /skill A/);
  assert.match(plan.steps[1].rationale.summary, /skill B/);
  assert.match(plan.steps[2].rationale.summary, /skill C/);
  // The third finding (ambiguous, user said no) became a skip step but
  // still carries skill C's rationale.
  assert.equal(plan.steps[2].action, "skip");
});

test("buildPlan: missing auditFindings falls back to deterministic finding", async () => {
  const prompter = createScriptedPrompt([]);
  const candidate = { ...baseCandidate }; // no auditFindings
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  assert.equal(plan.steps.length, 1);
  // Deterministic finding for route=local has confidence 1.0 → auto path.
  assert.equal(plan.steps[0].decisions["audit-auto"], true);
});

test("renderPlan: includes Why implement block from rationale", async () => {
  const prompter = createScriptedPrompt([]);
  const candidate = { ...baseCandidate, auditFindings: [highConfFinding()] };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  const md = renderPlan(plan);
  assert.match(md, /Why implement/);
  assert.match(md, /MIT license/);
  assert.match(md, /Audit summary/);
});

test("renderPlan: skip finding renders Why skip block", async () => {
  const prompter = createScriptedPrompt([]);
  const skipFinding = highConfFinding({
    recommendation: "skip",
    rationale: {
      summary: "Archived repo, no license.",
      pros: [],
      cons: ["Archived", "No LICENSE file"],
      notes: [],
    },
    suggestedAction: { action: "skip", payload: {} },
  });
  const candidate = { ...baseCandidate, auditFindings: [skipFinding] };
  const plan = await buildPlan({
    inputUrl: candidate.url,
    mode: "direct",
    evaluations: [candidate],
    prompter,
  });
  const md = renderPlan(plan);
  assert.match(md, /Why skip/);
  assert.match(md, /Archived/);
});
