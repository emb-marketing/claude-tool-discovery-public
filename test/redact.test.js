/**
 * Redaction patterns — extension tests for the v0.4 token shapes added
 * for YouTube (Google API key, AIza*) and Facebook (EAA*).
 *
 * Existing redact tests in e2e.test.js cover Anthropic, Firecrawl, and
 * GitHub key shapes. This file adds the new ones.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { redact, looksRedacted } from "../src/report/redact.js";

test("redact: Google API key (AIza*) is scrubbed", () => {
  // 39-char total: AIza (4) + 35 word chars
  const fakeKey = "AIzaSyD" + "x".repeat(32); // 4 + 3 + 32 = 39
  assert.equal(fakeKey.length, 39, "fixture must be exactly 39 chars to match the AIza* shape");
  const text = `Try this: YOUTUBE_API_KEY=${fakeKey} in your env`;
  const out = redact(text);
  assert.match(out, /\[REDACTED:google-api-key\]/);
  assert.doesNotMatch(out, /AIzaSyDxxx/);
});

test("redact: FB token (EAA*) is scrubbed", () => {
  const fakeToken = "EAA" + "A".repeat(60);
  const text = `Set FB_GRAPH_ACCESS_TOKEN=${fakeToken} when scraping fails`;
  const out = redact(text);
  assert.match(out, /\[REDACTED:fb-token\]/);
  assert.doesNotMatch(out, /EAAAAA/);
});

test("redact: looksRedacted detects unredacted Google key", () => {
  // AIza + 35 word chars = 39 total
  const fakeKey = "AIzaSy" + "B".repeat(33);
  assert.equal(fakeKey.length, 39);
  assert.equal(looksRedacted(fakeKey), false);
  assert.equal(looksRedacted(redact(fakeKey)), true);
});

test("redact: looksRedacted detects unredacted FB token", () => {
  const fakeToken = "EAA" + "C".repeat(60);
  assert.equal(looksRedacted(fakeToken), false);
  assert.equal(looksRedacted(redact(fakeToken)), true);
});

test("redact: leaves ordinary AIza-prefixed words alone (no false positive on short strings)", () => {
  // AIza alone or with too few trailing chars must NOT match the 39-char
  // Google key shape. False positives here would clobber legit content.
  const text = "AIzawhatever";
  const out = redact(text);
  assert.equal(out, text);
});

test("redact: leaves the literal substring 'EAA' alone when it isn't a token", () => {
  const text = "EAA stands for European Aviation Agency";
  const out = redact(text);
  assert.equal(out, text);
});
