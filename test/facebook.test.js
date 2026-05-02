/**
 * Facebook ingestion tests.
 *
 * Covers URL detection across the many FB URL shapes (posts, videos,
 * reels, fb.watch, /watch?v=, /share/p/, story.php) and the fixture-driven
 * extractor path. No live HTTP — the coverage harness handles real URLs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { urlKind, parseFacebookUrl } from "../src/url-kind.js";
import { combinedText } from "../src/parser/caption.js";
import { extractExplicit } from "../src/extract/explicit.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadFixture(name) {
  return JSON.parse(await readFile(join(__dirname, "fixtures", `${name}.json`), "utf8"));
}

test("urlKind detects facebook /<user>/posts/ URL", () => {
  const k = urlKind("https://www.facebook.com/zuck/posts/1234567890");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects facebook /<user>/videos/ URL", () => {
  const k = urlKind("https://www.facebook.com/zuck/videos/9876543210");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects facebook /reel/<id> URL", () => {
  const k = urlKind("https://www.facebook.com/reel/abc123def456");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects fb.watch short URL", () => {
  const k = urlKind("https://fb.watch/abcXYZ-/");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects /watch/?v= URL", () => {
  const k = urlKind("https://www.facebook.com/watch/?v=12345");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects /share/p/ URL", () => {
  const k = urlKind("https://www.facebook.com/share/p/abcXYZ123/");
  assert.equal(k.kind, "facebook");
});

test("urlKind detects story.php?story_fbid= URL", () => {
  const k = urlKind("https://www.facebook.com/story.php?story_fbid=12345&id=67890");
  assert.equal(k.kind, "facebook");
});

test("urlKind does NOT mark a plain facebook profile URL as a post", () => {
  // facebook.com/zuck is a profile, not a post.
  const k = urlKind("https://www.facebook.com/zuck");
  assert.notEqual(k.kind, "facebook");
});

test("parseFacebookUrl classifies post URL", () => {
  const r = parseFacebookUrl("https://www.facebook.com/example.user/posts/1234");
  assert.equal(r.kind, "post");
  assert.equal(r.id, "1234");
});

test("parseFacebookUrl classifies video URL", () => {
  const r = parseFacebookUrl("https://www.facebook.com/example.user/videos/9876");
  assert.equal(r.kind, "video");
  assert.equal(r.id, "9876");
});

test("parseFacebookUrl classifies reel URL", () => {
  const r = parseFacebookUrl("https://www.facebook.com/reel/abc");
  assert.equal(r.kind, "reel");
  assert.equal(r.id, "abc");
});

test("parseFacebookUrl classifies fb.watch URL", () => {
  const r = parseFacebookUrl("https://fb.watch/abcXYZ");
  assert.equal(r.kind, "watch");
  assert.equal(r.id, "abcXYZ");
});

test("parseFacebookUrl classifies share/v/ URL as video", () => {
  const r = parseFacebookUrl("https://www.facebook.com/share/v/1234abcd");
  assert.equal(r.kind, "video");
  assert.equal(r.id, "1234abcd");
});

test("facebook fixture: extractor finds github url in description", async () => {
  const post = await loadFixture("facebook-public-post");
  const text = combinedText(post);
  const got = extractExplicit(text);
  const githubs = got.filter((c) => c.kind === "github");
  assert.ok(githubs.length >= 1);
  assert.match(githubs[0].url, /github\.com\/example-org\/claude-stripe-receipts/);
});
