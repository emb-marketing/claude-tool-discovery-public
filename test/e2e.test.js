/**
 * End-to-end smoke tests using --dry mode against fixtures.
 *
 * Dry mode: skip Fetcher (use fixture directly), skip OCR (handled in
 * src/index.js by the dry flag), skip Inferencer. Evaluator is also
 * skipped because we don't want to hit the GitHub API in a unit test —
 * we test the report/redaction layer with synthesized evaluations.
 *
 * For the real "explicit" test we exercise extractExplicit + the
 * report rendering, asserting structure and redaction.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { extractExplicit } from "../src/extract/explicit.js";
import { renderReport } from "../src/report/template.js";
import { routeOne } from "../src/route/rules.js";
import { looksRedacted, redact } from "../src/report/redact.js";
import { config } from "../src/config.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadFixture(name) {
  const path = join(__dirname, "fixtures", `${name}.json`);
  return JSON.parse(await readFile(path, "utf8"));
}

test("explicit fixture extracts the github URL", async () => {
  const f = await loadFixture("explicit-github");
  const got = extractExplicit(f.caption);
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, "github");
  assert.match(got[0].url, /github\.com\/example-org\/claude-stripe-receipts/);
});

test("inferred-mcp fixture has zero explicit refs (would trigger inference)", async () => {
  const f = await loadFixture("inferred-mcp");
  const got = extractExplicit(f.caption);
  assert.equal(got.length, 0);
});

test("no-match fixture has zero explicit refs (would trigger inference and yield no candidates above threshold)", async () => {
  const f = await loadFixture("no-match");
  const got = extractExplicit(f.caption);
  assert.equal(got.length, 0);
});

test("renderReport produces a redacted Markdown body", async () => {
  const f = await loadFixture("explicit-github");
  const evaluation = routeOne({
    kind: "github",
    url: "https://github.com/example-org/claude-stripe-receipts",
    name: "claude-stripe-receipts",
    whatItIs: "Claude skill for parsing Stripe receipts",
    whatItDoes: "Reads Stripe receipts from your inbox and extracts line items.",
    summary: "x",
    provenance: { stars: 42, license: "MIT", lastCommit: "2026-04-15T00:00:00Z" },
    qualityFlags: [],
    runtimeShape: "local-cli",
    rationale: "Reads local mail; ties to local environment.",
    installSnippet: "npm install claude-stripe-receipts",
    confidence: 1.0,
  });

  const body = renderReport({
    url: f.url,
    mode: "explicit",
    caption: f.caption,
    author: f.author,
    evaluations: [evaluation],
    nearMisses: [],
    inferQuery: null,
    fetchSource: "fixture",
  });

  assert.match(body, /Discovery Report/);
  assert.match(body, /Recommended target.*local/);
  assert.match(body, /Confidence:.*1\.00/);
  assert.equal(looksRedacted(redact(body)), true);
});

test("renderReport with empty evaluations and inference notes works", () => {
  const body = renderReport({
    url: "https://www.instagram.com/p/x/",
    mode: "inferred",
    caption: "AI is changing everything",
    author: null,
    evaluations: [],
    nearMisses: [
      {
        url: "https://github.com/maybe/match",
        confidence: 0.3,
        metadata: { description: "could be a match" },
      },
    ],
    inferQuery: { terms: ["ai"], description: "vague AI workflow post" },
    fetchSource: "fixture",
  });
  assert.match(body, /No candidates met the routing threshold/i);
  assert.match(body, /Near-misses/);
  assert.match(body, /maybe\/match/);
});

test("threshold from config is sane", () => {
  assert.ok(config.confidenceThreshold > 0 && config.confidenceThreshold <= 1);
});
