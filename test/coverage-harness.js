#!/usr/bin/env node
/**
 * Coverage harness — opt-in script (NOT a unit test).
 *
 * Runs each fetcher in the kind-specific chain against a list of real URLs
 * and reports per-fetcher success / failure counts. Drives the user
 * decision in the v0.4 plan: "test each FB option to find what works,
 * set up a Meta token only if needed."
 *
 * Usage:
 *   node test/coverage-harness.js --kind facebook --urls test/fixtures/fb-urls.txt
 *   node test/coverage-harness.js --kind youtube --urls test/fixtures/yt-urls.txt
 *
 * The URLs file is one URL per line, '#' comments allowed. Output goes
 * to stdout as a Markdown table; stderr carries verbose progress.
 *
 * Failure modes are reported, not thrown — the goal is to measure, not
 * to gate CI.
 */

import { readFile } from "node:fs/promises";
import { fetchMedia } from "../src/fetchers/index.js";

function parseArgs(argv) {
  const opts = { kind: null, urls: null, verbose: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--kind") opts.kind = argv[++i];
    else if (a === "--urls") opts.urls = argv[++i];
    else if (a === "--verbose" || a === "-v") opts.verbose = true;
  }
  if (!opts.kind || !opts.urls) {
    process.stderr.write(
      "Usage: node test/coverage-harness.js --kind <facebook|youtube|instagram> --urls <file>\n"
    );
    process.exit(2);
  }
  return opts;
}

async function loadUrls(path) {
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

async function probe(url, kind) {
  const start = Date.now();
  try {
    const post = await fetchMedia(url, kind);
    return {
      url,
      ok: true,
      source: post.source,
      hasTitle: !!post.title,
      hasDescription: !!post.description,
      hasTranscript: !!post.transcript,
      hasCaption: !!post.caption,
      tookMs: Date.now() - start,
    };
  } catch (err) {
    return {
      url,
      ok: false,
      reason: err?.message || String(err),
      tookMs: Date.now() - start,
    };
  }
}

function printMarkdownTable(results) {
  process.stdout.write("\n## Coverage results\n\n");
  process.stdout.write("| URL | OK | Source | Title | Desc | Transcript | Caption | ms |\n");
  process.stdout.write("|---|---|---|---|---|---|---|---|\n");
  for (const r of results) {
    const truncatedUrl = r.url.length > 60 ? r.url.slice(0, 57) + "..." : r.url;
    if (r.ok) {
      process.stdout.write(
        `| ${truncatedUrl} | ✓ | ${r.source} | ${r.hasTitle ? "✓" : "·"} | ${r.hasDescription ? "✓" : "·"} | ${r.hasTranscript ? "✓" : "·"} | ${r.hasCaption ? "✓" : "·"} | ${r.tookMs} |\n`
      );
    } else {
      process.stdout.write(
        `| ${truncatedUrl} | ✗ | — | — | — | — | — | ${r.tookMs} |\n`
      );
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const pct = results.length > 0 ? ((okCount / results.length) * 100).toFixed(1) : "0.0";
  process.stdout.write(`\n**Success:** ${okCount}/${results.length} (${pct}%)\n`);

  // Failure summary by reason
  const failures = results.filter((r) => !r.ok);
  if (failures.length > 0) {
    process.stdout.write("\n### Failures\n\n");
    for (const f of failures) {
      process.stdout.write(`- ${f.url} → ${f.reason}\n`);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  const urls = await loadUrls(opts.urls);
  if (urls.length === 0) {
    process.stderr.write("No URLs in input file.\n");
    process.exit(1);
  }
  process.stderr.write(`Probing ${urls.length} ${opts.kind} URLs…\n`);

  const results = [];
  for (const url of urls) {
    if (opts.verbose) process.stderr.write(`  ${url}\n`);
    const r = await probe(url, opts.kind);
    results.push(r);
    if (opts.verbose) {
      process.stderr.write(
        `    ${r.ok ? "✓" : "✗"} ${r.ok ? r.source : r.reason} (${r.tookMs}ms)\n`
      );
    }
  }
  printMarkdownTable(results);
}

main().catch((err) => {
  process.stderr.write(`Harness failed: ${err.message}\n`);
  process.exit(1);
});
