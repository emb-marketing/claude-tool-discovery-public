/**
 * Tests for the deterministic Extractor. No network, no LLM.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { extractExplicit } from "../src/extract/explicit.js";
import { redact, looksRedacted } from "../src/report/redact.js";
import { urlKind, parseGithubUrl, parseNpmUrl } from "../src/url-kind.js";
import { isSparseCaption, captionMentionsLink, combinedText, extractHandles } from "../src/parser/caption.js";

test("extractor pulls a github URL with confidence 1.0", () => {
  const text = "check this out: https://github.com/openai/codex — neat";
  const out = extractExplicit(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "github");
  assert.equal(out[0].url, "https://github.com/openai/codex");
  assert.equal(out[0].confidence, 1.0);
  assert.equal(out[0].metadata.owner, "openai");
  assert.equal(out[0].metadata.repo, "codex");
});

test("extractor strips trailing punctuation from repo name", () => {
  const text = "see https://github.com/foo/bar.";
  const out = extractExplicit(text);
  assert.equal(out[0].metadata.repo, "bar");
});

test("extractor handles tree path", () => {
  const text = "https://github.com/foo/bar/tree/main/src";
  const out = extractExplicit(text);
  assert.equal(out[0].url, "https://github.com/foo/bar");
});

test("extractor pulls scoped npm package", () => {
  const text = "install: https://www.npmjs.com/package/@anthropic-ai/sdk";
  const out = extractExplicit(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "npm");
  assert.equal(out[0].metadata.pkg, "@anthropic-ai/sdk");
});

test("extractor pulls anthropic skill page", () => {
  const text = "https://docs.anthropic.com/claude/skills/getting-started";
  const out = extractExplicit(text);
  assert.equal(out.some((c) => c.kind === "anthropic-skill"), true);
});

test("extractor pulls mcp:// URI", () => {
  const text = "ship it: mcp://localhost:7100/notion";
  const out = extractExplicit(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "mcp-server");
});

test("extractor doesn't double-count a github URL as doc-link", () => {
  const text = "https://github.com/foo/bar";
  const out = extractExplicit(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "github");
});

test("extractor returns [] for prose with no links", () => {
  const text = "Just my thoughts on AI tooling.";
  const out = extractExplicit(text);
  assert.equal(out.length, 0);
});

test("redact scrubs anthropic key", () => {
  const s = "key=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA";
  const out = redact(s);
  assert.equal(out.includes("sk-ant-"), false);
  assert.equal(looksRedacted(out), true);
});

test("redact scrubs github token", () => {
  const s = "GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz1234567890";
  const out = redact(s);
  assert.equal(out.includes("ghp_a"), false);
});

test("redact scrubs ~/.config absolute path", () => {
  const s = `loaded /Users/test/.config/api-keys/firecrawl`;
  const out = redact(s);
  assert.equal(out.includes("/.config/"), false);
});

test("urlKind detects instagram post", () => {
  assert.equal(urlKind("https://www.instagram.com/p/abc123/").kind, "instagram");
  assert.equal(urlKind("https://www.instagram.com/reel/def/").kind, "instagram");
});

test("urlKind detects github repo", () => {
  assert.equal(urlKind("https://github.com/foo/bar").kind, "github");
});

test("urlKind detects npm package URL", () => {
  assert.equal(urlKind("https://www.npmjs.com/package/lodash").kind, "npm");
});

test("urlKind returns unknown for non-matching", () => {
  assert.equal(urlKind("https://example.com/").kind, "unknown");
});

test("parseGithubUrl extracts owner/repo", () => {
  const out = parseGithubUrl("https://github.com/foo/bar");
  assert.deepEqual(out, { owner: "foo", repo: "bar" });
});

test("parseGithubUrl strips .git suffix", () => {
  const out = parseGithubUrl("https://github.com/foo/bar.git");
  assert.equal(out.repo, "bar");
});

test("parseNpmUrl extracts scoped package", () => {
  const out = parseNpmUrl("https://www.npmjs.com/package/@scope/pkg");
  assert.deepEqual(out, { pkg: "@scope/pkg" });
});

test("isSparseCaption true for short", () => {
  assert.equal(isSparseCaption("hi"), true);
  assert.equal(isSparseCaption(""), true);
  assert.equal(isSparseCaption(null), true);
});

test("isSparseCaption false for long", () => {
  assert.equal(isSparseCaption("a".repeat(50)), false);
});

test("captionMentionsLink picks up github.com mention", () => {
  assert.equal(captionMentionsLink("see github.com/foo/bar"), true);
  assert.equal(captionMentionsLink("just thoughts"), false);
});

test("combinedText merges caption + ocr", () => {
  const out = combinedText("a", ["b", "c"]);
  assert.equal(out, "a\n\nb\n\nc");
});

test("extractHandles pulls @handles", () => {
  const out = extractHandles("hey @alice and @bob_dev check this");
  assert.deepEqual(out.sort(), ["alice", "bob_dev"]);
});
