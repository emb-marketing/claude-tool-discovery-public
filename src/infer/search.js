/**
 * Inference path: when the post has no explicit references, build a
 * search query from the post text and find the most likely candidate(s).
 *
 * Strategy:
 *   1) Ask Claude to distill the post text into 3-7 keyword search terms
 *      that describe the artifact (skill name, what it does, vendor cues).
 *   2) Run a GitHub search filtered by claude-code-related topics.
 *   3) Run a web search via Claude's web_search tool, scoped to recent +
 *      tool/skill keywords.
 *   4) Merge and de-dupe by GitHub URL.
 *
 * Scoring lives in ./score.js. This module just collects raw candidates.
 */

import Anthropic from "@anthropic-ai/sdk";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";

let _client = null;
function client() {
  if (_client) return _client;
  if (!config.anthropicApiKey) {
    throw new Error("ANTHROPIC_API_KEY not set");
  }
  _client = new Anthropic({ apiKey: config.anthropicApiKey });
  return _client;
}

/**
 * Distill the caption into a tight search query.
 *
 * @param {string} text
 * @returns {Promise<{ terms: string[], description: string }>}
 */
async function distillQuery(text) {
  return withCache("infer-distill", text, config.cacheTtl.webSearch, async () => {
    const resp = await client().messages.create({
      model: config.evaluatorModel,
      max_tokens: 400,
      system:
        "You help identify which open-source Claude Code skill, MCP server, or tool a social media post is describing. " +
        "Respond ONLY with JSON, no prose.",
      messages: [
        {
          role: "user",
          content: [
            "Post text:\n```",
            text.slice(0, 2000),
            "```",
            "",
            "Output JSON of the form:",
            `{ "terms": ["3-7 search keywords/phrases"], "description": "one-sentence neutral description of what's being described" }`,
            "Bias terms toward distinctive nouns (skill name, package name, what it does). Avoid generic words like 'AI' or 'tool'.",
          ].join("\n"),
        },
      ],
    });

    const txt = resp.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) return { terms: [], description: "" };
    try {
      const parsed = JSON.parse(m[0]);
      return {
        terms: Array.isArray(parsed.terms) ? parsed.terms.slice(0, 7) : [],
        description: typeof parsed.description === "string" ? parsed.description : "",
      };
    } catch {
      return { terms: [], description: "" };
    }
  });
}

async function githubSearch(terms) {
  if (terms.length === 0) return [];
  // Bias toward Claude / MCP topics. Include OR clause but keep query length
  // under GitHub's 256-char limit by trimming aggressively.
  const topicClause = "topic:claude-code OR topic:claude-skill OR topic:mcp-server OR topic:model-context-protocol";
  const termClause = terms.slice(0, 5).map((t) => JSON.stringify(t)).join(" ");
  const q = `${termClause} ${topicClause}`.slice(0, 250);

  const url = new URL("https://api.github.com/search/repositories");
  url.searchParams.set("q", q);
  url.searchParams.set("sort", "stars");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", "10");

  const headers = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "claude-tool-discovery/0.1",
  };
  if (config.githubToken) headers.authorization = `Bearer ${config.githubToken}`;

  return withCache("infer-gh", q, config.cacheTtl.webSearch, async () => {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      if (config.verbose) {
        console.error(`[infer] github search ${res.status}`);
      }
      return [];
    }
    const data = await res.json();
    return (data.items || []).map((it) => ({
      kind: "github",
      url: it.html_url,
      rawMatch: `gh-search:${q}`,
      confidence: 0,
      metadata: {
        owner: it.owner?.login,
        repo: it.name,
        description: it.description || "",
        topics: it.topics || [],
        stars: it.stargazers_count,
        pushedAt: it.pushed_at,
        license: it.license?.spdx_id || null,
        searchSource: "github",
      },
    }));
  });
}

async function webSearchViaClaude(description, terms) {
  if (!description && terms.length === 0) return [];

  const query = [description, ...terms.slice(0, 3)].filter(Boolean).join(" ").slice(0, 200);
  if (!query) return [];

  return withCache("infer-web", query, config.cacheTtl.webSearch, async () => {
    try {
      const resp = await client().messages.create({
        model: config.evaluatorModel,
        max_tokens: 1500,
        system:
          "Search the web for an open-source Claude Code skill, MCP server, or developer tool that matches the description. " +
          "Output JSON only, no prose. Return at most 5 candidates.",
        tools: [
          {
            type: "web_search_20250305",
            name: "web_search",
            max_uses: 3,
          },
        ],
        messages: [
          {
            role: "user",
            content: [
              `Description: ${query}`,
              "",
              "Search the web. Then output JSON of the form:",
              `{ "candidates": [{ "url": "...", "name": "...", "summary": "..." }] }`,
              "Prefer GitHub repositories, npm packages, or documentation pages on anthropic.com / claude.ai.",
              "If the search yields nothing relevant, return { \"candidates\": [] }.",
            ].join("\n"),
          },
        ],
      });

      const text = resp.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) return [];
      const parsed = JSON.parse(m[0]);
      const items = Array.isArray(parsed.candidates) ? parsed.candidates : [];

      return items
        .filter((c) => typeof c?.url === "string")
        .map((c) => ({
          kind: detectKindFromUrl(c.url),
          url: c.url,
          rawMatch: `web-search:${query}`,
          confidence: 0,
          metadata: {
            description: c.summary || "",
            name: c.name || "",
            searchSource: "web",
          },
        }));
    } catch (err) {
      if (config.verbose) {
        console.error(`[infer] web search failed: ${err.message}`);
      }
      return [];
    }
  });
}

function detectKindFromUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "github.com" || host === "www.github.com") return "github";
    if (host === "npmjs.com" || host === "www.npmjs.com") return "npm";
    if (
      host.endsWith("anthropic.com") ||
      host.endsWith("claude.ai")
    )
      return "anthropic-skill";
    if (
      host === "modelcontextprotocol.io" ||
      host === "smithery.ai" ||
      host === "mcp-server-finder.com"
    )
      return "mcp-server";
    return "doc-link";
  } catch {
    return "doc-link";
  }
}

/**
 * Top-level entry. Returns up to ~10 raw candidates, unscored.
 *
 * @param {string} text — combined caption + OCR
 * @returns {Promise<{ candidates: object[], query: { terms: string[], description: string } }>}
 */
export async function inferCandidates(text) {
  const query = await distillQuery(text);
  const [gh, web] = await Promise.all([
    githubSearch(query.terms),
    webSearchViaClaude(query.description, query.terms),
  ]);

  const seen = new Set();
  const merged = [];
  for (const c of [...gh, ...web]) {
    const key = c.url.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }
  return { candidates: merged, query };
}
