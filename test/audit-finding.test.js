/**
 * Tests for the AuditFinding shape, normalization, and the
 * deterministic-fallback builder. No network, no LLM.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  normalizeFinding,
  deterministicFinding,
  defaultActionFor,
} from "../src/audit/finding.js";

const sampleEval = {
  kind: "github",
  url: "https://github.com/foo/bar",
  name: "bar",
  whatItIs: "A skill",
  whatItDoes: "Does things",
  route: "local",
  routeReason: "tied to local IDE",
  qualityFlags: ["thin-readme"],
  provenance: { license: "MIT", stars: 42, lastCommit: "2026-04-01T00:00:00Z" },
  confidence: 0.9,
};

test("normalizeFinding: clamps confidence to [0,1]", () => {
  const f = normalizeFinding({
    artifactKind: "skill",
    name: "x",
    confidence: 5,
    recommendation: "implement",
    rationale: { summary: "ok", pros: [], cons: [], notes: [] },
  });
  assert.equal(f.confidence, 1);

  const g = normalizeFinding({
    artifactKind: "skill",
    name: "y",
    confidence: -3,
    recommendation: "skip",
  });
  assert.equal(g.confidence, 0);
});

test("normalizeFinding: rejects unknown kind/recommendation", () => {
  const f = normalizeFinding({
    artifactKind: "not-a-thing",
    recommendation: "absolutely-not",
    name: "x",
  });
  assert.equal(f.artifactKind, "whole-repo");
  assert.equal(f.recommendation, "ambiguous");
});

test("normalizeFinding: returns null for non-objects", () => {
  assert.equal(normalizeFinding(null), null);
  assert.equal(normalizeFinding("string"), null);
});

test("normalizeFinding: drops invalid suggestedAction", () => {
  const f = normalizeFinding({
    artifactKind: "skill",
    name: "x",
    suggestedAction: { action: "nuke-from-orbit", payload: {} },
  });
  assert.equal(f.suggestedAction, null);
});

test("deterministicFinding: skip route → skip recommendation + skip action", () => {
  const f = deterministicFinding({ ...sampleEval, route: "skip" });
  assert.equal(f.recommendation, "skip");
  assert.equal(f.suggestedAction.action, "skip");
});

test("deterministicFinding: github + local → install-local-skill", () => {
  const f = deterministicFinding(sampleEval, {
    artifactKind: "skill",
    name: "parse-receipts",
    pathInRepo: "skills/parse-receipts",
  });
  assert.equal(f.recommendation, "implement");
  assert.equal(f.suggestedAction.action, "install-local-skill");
  assert.equal(f.suggestedAction.payload.skillName, "parse-receipts");
});

test("deterministicFinding: surfaces qualityFlags into rationale", () => {
  const f = deterministicFinding({
    ...sampleEval,
    route: "skip",
    qualityFlags: ["archived", "no-license"],
  });
  const blob = JSON.stringify(f.rationale);
  assert.match(blob, /archived/i);
  assert.match(blob, /LICENSE/i);
});

test("defaultActionFor: mcp-server → add-mcp-entry-global", () => {
  const a = defaultActionFor(
    { artifactKind: "mcp-server", name: "my-mcp" },
    sampleEval
  );
  assert.equal(a.action, "add-mcp-entry-global");
  assert.equal(a.payload.name, "my-mcp");
});

test("defaultActionFor: route=vps → queue-vps-install regardless of kind", () => {
  const a = defaultActionFor(
    { artifactKind: "skill", name: "x" },
    { ...sampleEval, route: "vps" }
  );
  assert.equal(a.action, "queue-vps-install");
});
