/**
 * Centralized configuration. All env reads happen here.
 *
 * Env vars are loaded from .env if present (via dotenv), with overrides from
 * the actual process environment. No secrets are exported by name — callers
 * pull `config.anthropicApiKey`, never read `process.env` directly elsewhere.
 */

import dotenv from "dotenv";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");

dotenv.config({ path: join(projectRoot, ".env"), quiet: true });

function expandHome(p) {
  if (!p) return p;
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

function envFlag(name, fallback) {
  const v = process.env[name];
  if (v == null || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function envNum(name, fallback) {
  const v = process.env[name];
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// gh auth token fallback for GITHUB_TOKEN — only attempt if env is missing.
// Uses execFileSync (no shell) and a hardcoded argv; nothing user-controlled.
function resolveGithubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    const tok = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return tok || null;
  } catch {
    return null;
  }
}

export const config = {
  projectRoot,

  // Required
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || null,
  firecrawlApiKey: process.env.FIRECRAWL_API_KEY || null,

  // Optional
  githubToken: resolveGithubToken(),
  igGraphAccessToken: process.env.IG_GRAPH_ACCESS_TOKEN || null,
  fbGraphAccessToken: process.env.FB_GRAPH_ACCESS_TOKEN || null,
  // Optional — YouTube Data API v3 key. When set, the YT fetcher chain
  // augments oEmbed metadata with the full description + duration.
  // Without it, the chain still works using transcript + oEmbed only.
  youtubeApiKey: process.env.YOUTUBE_API_KEY || null,

  // Tuning
  confidenceThreshold: envNum(
    "TOOL_DISCOVERY_CONFIDENCE_THRESHOLD",
    0.55
  ),
  maxCandidates: envNum("TOOL_DISCOVERY_MAX_CANDIDATES", 4),

  // Paths
  reportDir: expandHome(
    process.env.TOOL_DISCOVERY_REPORT_DIR || "~/.claude/reports/tool-discovery"
  ),
  cacheDir: resolve(
    projectRoot,
    process.env.TOOL_DISCOVERY_CACHE_DIR || ".cache"
  ),
  vpsSyncScript: process.env.TOOL_DISCOVERY_SYNC_SCRIPT
    ? expandHome(process.env.TOOL_DISCOVERY_SYNC_SCRIPT)
    : null,

  // Cache TTLs (ms)
  cacheTtl: {
    igFetch: 24 * 60 * 60 * 1000,
    youtubeFetch: 24 * 60 * 60 * 1000,
    facebookFetch: 24 * 60 * 60 * 1000,
    githubMeta: 12 * 60 * 60 * 1000,
    npmMeta: 6 * 60 * 60 * 1000,
    webSearch: 12 * 60 * 60 * 1000,
    ocr: 7 * 24 * 60 * 60 * 1000,
    audit: 24 * 60 * 60 * 1000,
  },

  // Deep-audit tuning. The audit fires automatically on direct-pipeline
  // URLs unless --no-audit is passed. askThreshold is the confidence
  // floor below which the interactive layer still asks the user Q&A.
  audit: {
    askThreshold: envNum("TOOL_DISCOVERY_AUDIT_ASK_THRESHOLD", 0.8),
    maxRepoSizeMb: envNum("TOOL_DISCOVERY_AUDIT_MAX_REPO_MB", 100),
    cloneTimeoutMs: envNum("TOOL_DISCOVERY_AUDIT_CLONE_TIMEOUT_MS", 30_000),
    ttlHours: envNum("TOOL_DISCOVERY_AUDIT_TTL_HOURS", 24),
  },

  // Models
  evaluatorModel: process.env.TOOL_DISCOVERY_EVAL_MODEL || "claude-sonnet-4-6",
  ocrModel: process.env.TOOL_DISCOVERY_OCR_MODEL || "claude-sonnet-4-6",

  // Fetcher concurrency
  outboundConcurrency: envNum("TOOL_DISCOVERY_CONCURRENCY", 2),

  // Verbose logging when truthy
  verbose: envFlag("TOOL_DISCOVERY_VERBOSE", false),
};

/**
 * Throws if any required key is missing. Call this at the start of a real
 * (non-dry) run so failures happen up front.
 */
export function assertRequiredSecrets({ needFirecrawl = true } = {}) {
  const missing = [];
  if (!config.anthropicApiKey) missing.push("ANTHROPIC_API_KEY");
  if (needFirecrawl && !config.firecrawlApiKey) missing.push("FIRECRAWL_API_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Missing required env vars: ${missing.join(", ")}. ` +
        `Copy .env.example to .env and fill them in.`
    );
  }
}

export { projectRoot };
