/**
 * Deterministic, regex-based extraction of explicit references in a text
 * blob (caption + OCR output).
 *
 * Each match becomes a candidate with confidence 1.0. The Inferencer only
 * runs if this module returns zero candidates (or `--force-infer`).
 *
 * Output shape:
 *   {
 *     kind:         "github" | "anthropic-skill" | "npm" | "mcp-server" | "doc-link",
 *     url:          string,
 *     rawMatch:     string,
 *     confidence:   1.0,
 *     metadata?:    { owner?, repo?, pkg?, ... }
 *   }
 *
 * Order of patterns matters — github / anthropic / npm / mcp before generic
 * doc links so a github URL doesn't get demoted to "doc".
 */

const PATTERNS = [
  {
    kind: "github",
    re: /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(?:tree|blob)\/[^\s)]*)?/g,
    build(match) {
      const [full, owner, repo] = match;
      const cleanRepo = repo.replace(/[.,]+$/, "");
      return {
        kind: "github",
        url: `https://github.com/${owner}/${cleanRepo}`,
        rawMatch: full,
        confidence: 1.0,
        metadata: { owner, repo: cleanRepo },
      };
    },
  },
  {
    kind: "anthropic-skill",
    re: /https?:\/\/(?:www\.)?(?:docs\.)?(?:anthropic|claude)\.(?:com|ai)\/[^\s)]*skills?[^\s)]*/gi,
    build(match) {
      return {
        kind: "anthropic-skill",
        url: match[0],
        rawMatch: match[0],
        confidence: 1.0,
      };
    },
  },
  {
    kind: "npm",
    re: /https?:\/\/(?:www\.)?npmjs\.com\/package\/(@[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+)/g,
    build(match) {
      const [full, pkg] = match;
      return {
        kind: "npm",
        url: `https://www.npmjs.com/package/${pkg}`,
        rawMatch: full,
        confidence: 1.0,
        metadata: { pkg },
      };
    },
  },
  {
    kind: "mcp-server",
    re: /\b(?:mcp|stdio):\/\/[^\s)]+/g,
    build(match) {
      return {
        kind: "mcp-server",
        url: match[0],
        rawMatch: match[0],
        confidence: 1.0,
      };
    },
  },
  {
    kind: "mcp-server",
    re: /https?:\/\/[^\s)]*\b(?:modelcontextprotocol|smithery|mcp-server-finder)[^\s)]*/gi,
    build(match) {
      return {
        kind: "mcp-server",
        url: match[0],
        rawMatch: match[0],
        confidence: 1.0,
      };
    },
  },
  {
    kind: "doc-link",
    re: /\bhttps?:\/\/[^\s)]+/g,
    build(match) {
      return {
        kind: "doc-link",
        url: match[0],
        rawMatch: match[0],
        confidence: 1.0,
      };
    },
  },
];

/**
 * Pull all explicit references from `text`. Earlier-matched ranges are
 * "claimed" so the generic doc-link fallback doesn't double-count a
 * github URL we already extracted.
 *
 * @param {string} text
 * @returns {Array<object>}
 */
export function extractExplicit(text) {
  if (!text || typeof text !== "string") return [];

  const claimed = []; // [start, end) ranges already claimed
  const out = [];
  const seenUrls = new Set();

  function isClaimed(start, end) {
    return claimed.some(([s, e]) => start < e && end > s);
  }

  for (const { re, build } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (isClaimed(start, end)) continue;
      const candidate = build(match);
      if (seenUrls.has(candidate.url)) continue;
      seenUrls.add(candidate.url);
      out.push(candidate);
      claimed.push([start, end]);
    }
  }

  return out;
}
