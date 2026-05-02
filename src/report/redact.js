/**
 * Strip secrets and absolute paths to ~/.config from any string before it's
 * written to disk or printed. Defense-in-depth: callers should never log
 * raw secrets, but this is the last line.
 *
 * Patterns:
 *   - Anthropic key prefixes: sk-ant-*
 *   - Firecrawl key prefixes: fcs-*, fc-*
 *   - GitHub token prefixes: ghp_, ghs_, gho_, ghu_, ghr_
 *   - npm token prefix: npm_
 *   - Generic JWT-shaped strings (header.payload.signature)
 *   - Absolute paths under ~/.config/
 *   - `Bearer <anything>` and `Authorization: ...` lines
 *
 * Also redacts any value that exactly matches a known secret from config.
 */

import { homedir } from "node:os";
import { config } from "../config.js";

const PATTERNS = [
  { name: "anthropic-key", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "firecrawl-key", re: /fcs-[A-Za-z0-9_-]{16,}/g },
  { name: "firecrawl-key-alt", re: /\bfc-[A-Za-z0-9]{20,}\b/g },
  { name: "github-token", re: /\bgh[psouar]_[A-Za-z0-9]{20,}\b/g },
  { name: "npm-token", re: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  // Google API keys (incl. YouTube Data API v3) start with `AIza` and are
  // 39 chars total. Always start of a word to avoid clobbering substrings.
  { name: "google-api-key", re: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  // Facebook user / page / app access tokens. The common shapes:
  //   EAA<APPID-base64>... — long-lived user / page tokens
  //   <appid>|<secret>      — app access token
  // Both are >40 chars typically. We match the EAA-prefixed form
  // explicitly and the appid|secret form via the bearer-header pattern
  // when used in headers.
  { name: "fb-token", re: /\bEAA[A-Za-z0-9]{20,}\b/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g },
  { name: "bearer-header", re: /Bearer\s+[A-Za-z0-9._\-]+/gi },
  { name: "authorization-header", re: /Authorization:\s*\S+/gi },
];

/**
 * Replace each matched secret with `[REDACTED:<name>]`.
 *
 * @param {string} input
 * @returns {string}
 */
export function redact(input) {
  if (typeof input !== "string") return input;
  let out = input;

  // 1) Pattern-based redaction
  for (const { name, re } of PATTERNS) {
    out = out.replace(re, `[REDACTED:${name}]`);
  }

  // 2) Path redaction — strip any absolute path that descends through .config,
  // regardless of which user's homedir it belongs to. Catches both the
  // current user's keys (defense in depth) and any leaked paths from other
  // contexts (cron logs, fixture files, etc.).
  out = out.replace(
    /(?:\/[A-Za-z0-9._-]+){1,4}\/\.config(?:\/[^\s)'"`]*)?/g,
    "[REDACTED:config-path]"
  );

  // Also catch the home-only form ~/.config/...
  out = out.replace(
    /~\/\.config(?:\/[^\s)'"`]*)?/g,
    "[REDACTED:config-path]"
  );

  // (homedir kept for future use — currently the regex above is sufficient)
  void homedir;

  // 3) Exact-value redaction for known-loaded secrets
  for (const secret of [
    config.anthropicApiKey,
    config.firecrawlApiKey,
    config.githubToken,
    config.igGraphAccessToken,
    config.fbGraphAccessToken,
    config.youtubeApiKey,
  ]) {
    if (secret && secret.length >= 12 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED:exact-match]");
    }
  }

  return out;
}

/**
 * Quick assertion: does the string still look like it might contain a secret?
 * Used in tests and as a sanity check before write.
 */
export function looksRedacted(input) {
  if (typeof input !== "string") return true;
  for (const { re } of PATTERNS) {
    re.lastIndex = 0;
    if (re.test(input)) return false;
  }
  return true;
}
