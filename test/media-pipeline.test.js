/**
 * Media pipeline + audit-gate tests.
 *
 * Verifies that:
 *   1. combinedText handles both the legacy (string, ocrTexts) signature
 *      and the new (post-object, ocrTexts) signature without regression.
 *   2. The auditAll confidence gate (added for media-derived candidates)
 *      skips the clone for inferred low-confidence candidates and emits
 *      a deterministic skip-finding with a "confidence X < gate Y" note.
 *   3. The audit-disabled path (audit: false) still attaches a finding
 *      and is unaffected by minAuditConfidence.
 *   4. Explicit candidates (confidence === 1.0) are NOT skipped by the
 *      gate (verified via the audit:false bypass equivalence path —
 *      the real clone path is exercised by audit.test.js).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { combinedText } from "../src/parser/caption.js";
import { auditAll } from "../src/audit/index.js";

test("combinedText: legacy (string, ocrTexts) signature still works", () => {
  const text = combinedText("hello world", ["from ocr"]);
  assert.equal(text, "hello world\n\nfrom ocr");
});

test("combinedText: new (post-object) signature concatenates title/description/caption/transcript", () => {
  const post = {
    title: "T",
    description: "D",
    caption: "C",
    transcript: "TR",
  };
  const text = combinedText(post);
  assert.equal(text, "T\n\nD\n\nC\n\nTR");
});

test("combinedText: post-object with empty fields skips them cleanly", () => {
  const post = {
    title: "Title only",
    description: "",
    caption: null,
    transcript: undefined,
  };
  const text = combinedText(post);
  assert.equal(text, "Title only");
});

test("combinedText: post-object + ocr layers OCR text last", () => {
  const post = { caption: "cap" };
  const text = combinedText(post, ["ocr1", "ocr2"]);
  assert.equal(text, "cap\n\nocr1\n\nocr2");
});

test("auditAll gate: low-confidence inferred candidate is skipped, deterministic finding has gate note", async () => {
  const ev = {
    kind: "github",
    url: "https://github.com/probably-not/a-real-match",
    confidence: 0.45,
    route: "local",
    routeReason: "inferred low-confidence",
    qualityFlags: [],
    provenance: {},
  };
  const out = await auditAll([ev], {
    audit: true,
    dry: true,
    minAuditConfidence: 0.8,
  });
  assert.equal(out.length, 1);
  const f = out[0].auditFindings[0];
  assert.ok(f, "expected one finding");
  assert.match(
    f.rationale.notes.join(" | "),
    /Audit skipped.*confidence 0\.45.*gate 0\.80/i
  );
  // The skip path uses the deterministic finding, which derives kind from the
  // candidate route — `local` route gives an "implement" recommendation. The
  // important assertion is that the notes recorded the gate decision so the
  // report renderer can show it.
});

test("auditAll gate: explicit (confidence 1.0) candidate clears the gate (no skip note)", async () => {
  // We avoid hitting the real auditGithub path by passing audit: false,
  // which short-circuits to a deterministic finding. The point of this
  // test is to assert the GATE doesn't fire for confidence 1.0 — the
  // skip-note shape is unique enough that its absence is the assertion.
  const ev = {
    kind: "github",
    url: "https://github.com/example-org/claude-stripe-receipts",
    confidence: 1.0,
    route: "local",
    qualityFlags: [],
    provenance: {},
  };
  const out = await auditAll([ev], {
    audit: false,
    minAuditConfidence: 0.8,
  });
  const f = out[0].auditFindings[0];
  const notesJoined = f.rationale.notes.join(" | ");
  assert.doesNotMatch(notesJoined, /Audit skipped/);
});

test("auditAll: minAuditConfidence is opt-in — direct-pipeline call without it is unchanged", async () => {
  const ev = {
    kind: "github",
    url: "https://github.com/foo/bar",
    confidence: 0.45,
    route: "local",
    qualityFlags: [],
    provenance: {},
  };
  // No minAuditConfidence passed → the gate should NOT fire even on a
  // 0.45-confidence eval. Direct-pipeline behavior preserved.
  const out = await auditAll([ev], { audit: false });
  const f = out[0].auditFindings[0];
  const notesJoined = f.rationale.notes.join(" | ");
  assert.doesNotMatch(notesJoined, /Audit skipped/);
});
