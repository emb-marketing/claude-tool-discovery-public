/**
 * Confidence scoring for inferred candidates.
 *
 * Score = sum of:
 *   - Lexical overlap between post text and candidate description (50%)
 *   - Topic match — claude-code / mcp / claude-skill topics (20%)
 *   - Recency — recent pushes score higher (15%)
 *   - Maintainer signal — has license + stars >= 5 (15%)
 *
 * Threshold (config.confidenceThreshold, default 0.55) gates whether the
 * router treats a candidate as a real recommendation. Below threshold,
 * the candidate appears in the "near-misses" section of the report.
 */

const CLAUDE_TOPICS = new Set([
  "claude",
  "claude-code",
  "claude-skill",
  "claude-skills",
  "anthropic",
  "mcp",
  "mcp-server",
  "model-context-protocol",
]);

function tokenize(text) {
  if (!text) return new Set();
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3)
  );
}

function lexicalOverlap(post, desc) {
  const pTok = tokenize(post);
  const dTok = tokenize(desc);
  if (pTok.size === 0 || dTok.size === 0) return 0;
  let hits = 0;
  for (const t of pTok) if (dTok.has(t)) hits++;
  // Normalize against the smaller set so a long post doesn't dominate.
  return hits / Math.max(1, Math.min(pTok.size, dTok.size));
}

function topicMatch(topics) {
  if (!Array.isArray(topics) || topics.length === 0) return 0;
  for (const t of topics) {
    if (CLAUDE_TOPICS.has(t.toLowerCase())) return 1;
  }
  return 0;
}

function recencyScore(pushedAt) {
  if (!pushedAt) return 0;
  const t = Date.parse(pushedAt);
  if (!Number.isFinite(t)) return 0;
  const days = (Date.now() - t) / (1000 * 60 * 60 * 24);
  if (days <= 30) return 1.0;
  if (days <= 90) return 0.8;
  if (days <= 180) return 0.6;
  if (days <= 365) return 0.4;
  return 0.1;
}

function maintainerScore(meta) {
  let s = 0;
  if (meta?.license) s += 0.5;
  const stars = meta?.stars ?? 0;
  if (stars >= 5) s += 0.25;
  if (stars >= 50) s += 0.25;
  return Math.min(1, s);
}

/**
 * @param {object} candidate — raw candidate from search.js
 * @param {string} postText  — combined caption + OCR
 * @returns {{ score: number, breakdown: object }}
 */
export function scoreCandidate(candidate, postText) {
  const meta = candidate.metadata || {};
  const desc = `${meta.name || ""} ${meta.description || ""}`;

  const lex = lexicalOverlap(postText, desc);
  const topic = topicMatch(meta.topics);
  const recency = recencyScore(meta.pushedAt);
  const maintainer = maintainerScore(meta);

  const score =
    lex * 0.5 + topic * 0.2 + recency * 0.15 + maintainer * 0.15;

  return {
    score: Math.max(0, Math.min(1, score)),
    breakdown: { lex, topic, recency, maintainer },
  };
}

/**
 * Score every candidate, sort descending, attach `confidence` and
 * `scoreBreakdown` in place.
 */
export function scoreAll(candidates, postText) {
  const out = candidates.map((c) => {
    const { score, breakdown } = scoreCandidate(c, postText);
    return { ...c, confidence: score, scoreBreakdown: breakdown };
  });
  out.sort((a, b) => b.confidence - a.confidence);
  return out;
}
