#!/usr/bin/env node
/**
 * CLI for claude-tool-discovery.
 *
 * Default behavior (v0.2): interactive — Q&A → plan → approval → execute.
 * Pass `--report-only` for the v0.1 batch behavior (Markdown report, no
 * questions, no execution).
 *
 * Usage:
 *   discover <url> [flags]
 *   discover --batch <file> [flags]
 *   discover --dry --fixture <name>
 *
 * See `discover --help` for the full flag list.
 */

import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { discoverFromUrl } from "../src/index.js";
import { config } from "../src/config.js";
import { isInteractiveTty } from "../src/interactive/prompt.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");

const HELP = `\
discover — IG post / GitHub / npm / Anthropic-skill / MCP URL → routing recommendation

Usage:
  discover <url> [flags]
  discover --batch <file> [flags]
  discover --dry --fixture <name>

Modes:
  (default)                Interactive: Q&A → plan → approval → execute
  --report-only            Write a Markdown report, no prompts or installs
  --batch <file>           Process URLs from a file (forces report-only)

Flags:
  --no-ocr                 Skip Claude vision OCR
  --no-audit               Skip the deep audit (clone + tree walk).
                           Audit is on by default for direct (GitHub /
                           npm / Anthropic-skill / MCP) URLs and adds
                           per-artifact "why implement / why skip"
                           reasoning to the plan.
  --force-infer            Run inference even if explicit refs are found
  --paste-caption "<txt>"  Bypass the IG fetcher
  --dry                    Skip network calls (used with --fixture)
  --fixture <name>         Load test/fixtures/<name>.json
  --verbose                Extra logging
  -h, --help               Show this help
`;

function parseArgs(argv) {
  const opts = {
    url: null,
    batch: null,
    sync: false,
    noOcr: false,
    forceInfer: false,
    pasteCaption: null,
    dry: false,
    fixture: null,
    verbose: false,
    reportOnly: false,
    audit: true,
  };
  const args = [...argv];
  while (args.length) {
    const a = args.shift();
    switch (a) {
      case "-h":
      case "--help":
        console.log(HELP);
        process.exit(0);
      case "--sync": opts.sync = true; break;
      case "--no-ocr": opts.noOcr = true; break;
      case "--no-audit": opts.audit = false; break;
      case "--force-infer": opts.forceInfer = true; break;
      case "--dry": opts.dry = true; break;
      case "--verbose": opts.verbose = true; break;
      case "--report-only": opts.reportOnly = true; break;
      case "--paste-caption": opts.pasteCaption = args.shift(); break;
      case "--fixture": opts.fixture = args.shift(); break;
      case "--batch":
        opts.batch = args.shift();
        opts.reportOnly = true; // batch implies non-interactive
        break;
      default:
        if (a.startsWith("--")) {
          console.error(`Unknown flag: ${a}`);
          process.exit(2);
        }
        if (!opts.url) opts.url = a;
        else {
          console.error(`Unexpected positional argument: ${a}`);
          process.exit(2);
        }
    }
  }
  return opts;
}

async function loadFixture(name) {
  const path = join(projectRoot, "test", "fixtures", `${name}.json`);
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw);
}

async function syncReportToVps(path) {
  if (!config.vpsSyncScript) {
    throw new Error("TOOL_DISCOVERY_SYNC_SCRIPT is not configured");
  }
  return new Promise((resolveP, rejectP) => {
    const child = spawn(config.vpsSyncScript, ["report", path, "--kind", "tool-discovery"], {
      stdio: "inherit",
    });
    child.on("error", rejectP);
    child.on("exit", (code) => {
      if (code === 0) resolveP();
      else rejectP(new Error(`sync script exited ${code}`));
    });
  });
}

async function runOne(url, opts) {
  let fixture = null;
  if (opts.fixture) fixture = await loadFixture(opts.fixture);

  // Decide interactive vs report-only.
  const interactive = !opts.reportOnly && isInteractiveTty() && !opts.dry;
  if (!interactive && !opts.reportOnly) {
    // Auto-fallback: explain why we're in report-only mode.
    if (opts.dry) {
      console.error("(dry mode → report-only; pipeline runs without prompts)");
    } else if (!isInteractiveTty()) {
      console.error("(stdin is not a TTY → report-only)");
    }
  }

  const result = await discoverFromUrl(url, {
    sync: opts.sync,
    noOcr: opts.noOcr,
    forceInfer: opts.forceInfer,
    pasteCaption: opts.pasteCaption,
    dry: opts.dry,
    fixture,
    interactive,
    audit: opts.audit,
  });

  if (interactive) {
    // Orchestrator already printed its own progress; just summarize.
    if (result.decision !== "approved") {
      console.log(`✗ ${result.decision}`);
    } else {
      const ok = (result.results || []).filter((r) => r.ok).length;
      const fail = (result.results || []).length - ok;
      console.log(`✔ Plan executed: ${ok} ok, ${fail} failed.`);
      if (result.path) console.log(`  Report: ${result.path}`);
    }
  } else {
    console.log(`✔ Report written: ${result.path}`);
    console.log(`  Mode:           ${result.mode}`);
    console.log(`  Candidates:     ${result.evaluations.length}`);
    console.log(`  Near-misses:    ${result.nearMisses.length}`);
  }

  if (opts.sync && result.path) {
    try {
      await syncReportToVps(result.path);
      console.log(`  Synced: ✔`);
    } catch (err) {
      console.error(`  Sync failed: ${err.message}`);
    }
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.verbose) process.env.TOOL_DISCOVERY_VERBOSE = "1";

  if (opts.batch) {
    const file = await readFile(opts.batch, "utf8");
    const urls = file
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .filter((l) => !l.startsWith("#"));
    let ok = 0;
    let fail = 0;
    for (const url of urls) {
      try {
        await runOne(url, opts);
        ok++;
      } catch (err) {
        console.error(`✗ ${url}: ${err.message}`);
        fail++;
      }
    }
    console.log(`Batch complete: ${ok} ok, ${fail} failed.`);
    process.exit(fail > 0 ? 1 : 0);
  }

  // Dry mode with fixture is allowed without a URL.
  if (opts.dry && opts.fixture && !opts.url) {
    opts.url = "https://www.instagram.com/p/DRY/";
  }

  if (!opts.url) {
    console.error("error: <url> is required\n");
    console.error(HELP);
    process.exit(2);
  }

  await runOne(opts.url, opts);
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  if (process.env.TOOL_DISCOVERY_VERBOSE) console.error(err.stack);
  process.exit(1);
});
