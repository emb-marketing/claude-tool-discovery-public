/**
 * YouTube ingestion tests.
 *
 * Covers URL detection, video-id parsing (with safety constraints), and
 * the transcript-fixture flow into the extractor. Doesn't hit the real
 * youtube-transcript or oEmbed endpoints — those are exercised by the
 * coverage harness, not unit tests.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { urlKind, parseYouTubeUrl } from "../src/url-kind.js";
import { combinedText } from "../src/parser/caption.js";
import { extractExplicit } from "../src/extract/explicit.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadFixture(name) {
  return JSON.parse(await readFile(join(__dirname, "fixtures", `${name}.json`), "utf8"));
}

test("urlKind detects youtube watch URL", () => {
  const k = urlKind("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(k.kind, "youtube");
});

test("urlKind detects youtu.be short URL", () => {
  const k = urlKind("https://youtu.be/dQw4w9WgXcQ");
  assert.equal(k.kind, "youtube");
});

test("urlKind detects youtube shorts URL", () => {
  const k = urlKind("https://www.youtube.com/shorts/abc123XYZ-_");
  assert.equal(k.kind, "youtube");
});

test("urlKind detects mobile youtube URL", () => {
  const k = urlKind("https://m.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(k.kind, "youtube");
});

test("urlKind does NOT mark a youtube user-page URL as a video", () => {
  // /@channelhandle is a channel page, not a video.
  const k = urlKind("https://www.youtube.com/@somechannel");
  assert.notEqual(k.kind, "youtube");
});

test("parseYouTubeUrl extracts the canonical 11-char id from watch", () => {
  const r = parseYouTubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(r.videoId, "dQw4w9WgXcQ");
});

test("parseYouTubeUrl extracts id from youtu.be short URL", () => {
  const r = parseYouTubeUrl("https://youtu.be/dQw4w9WgXcQ");
  assert.equal(r.videoId, "dQw4w9WgXcQ");
});

test("parseYouTubeUrl extracts id from /shorts/", () => {
  const r = parseYouTubeUrl("https://www.youtube.com/shorts/abc123XYZ-_");
  assert.equal(r.videoId, "abc123XYZ-_");
});

test("parseYouTubeUrl rejects ids with spaces or shell metacharacters (spawn safety)", () => {
  // Even though the URL parser would reject most of these as invalid URLs,
  // the parseYouTubeUrl validator is the second line of defense for argv.
  const cases = [
    "https://www.youtube.com/watch?v=foo;rm",
    "https://www.youtube.com/watch?v=foo bar",
    "https://www.youtube.com/watch?v=$(whoami)",
    "https://www.youtube.com/watch?v=`id`",
    "https://www.youtube.com/watch?v=../etc/passwd",
  ];
  for (const u of cases) {
    assert.equal(parseYouTubeUrl(u), null, `expected null for ${u}`);
  }
});

test("youtube fixture: combinedText flattens title + description + transcript", async () => {
  const post = await loadFixture("youtube-claude-tutorial");
  const text = combinedText(post);
  assert.match(text, /Build a Claude Code skill/);
  assert.match(text, /Repo: https:\/\/github\.com\/example-org\/claude-stripe-receipts/);
  assert.match(text, /walk through building a Claude Code skill/);
});

test("youtube fixture: extractor finds the github url in the description", async () => {
  const post = await loadFixture("youtube-claude-tutorial");
  const text = combinedText(post);
  const got = extractExplicit(text);
  const githubs = got.filter((c) => c.kind === "github");
  assert.ok(githubs.length >= 1, "expected at least one github candidate");
  assert.match(githubs[0].url, /github\.com\/example-org\/claude-stripe-receipts/);
  assert.equal(githubs[0].confidence, 1.0);
});
