/**
 * Evaluate a generic MCP-server URL when no underlying GitHub repo is
 * available. Many MCP server links resolve to a GitHub repo eventually —
 * if so, we redirect to evaluateGithub.
 *
 * If we can't find a GitHub backing repo, we degrade to a thin record
 * with whatever metadata we can scrape from the page.
 */

import * as cheerio from "cheerio";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";
import { evaluateGithub } from "./github.js";

async function tryGithubFromPage(url) {
  const res = await fetch(url, {
    headers: { "user-agent": "claude-tool-discovery/0.1" },
  });
  if (!res.ok) return null;
  const html = await res.text();
  const m = html.match(/https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/);
  return m ? m[0] : null;
}

export async function evaluateMcp(url) {
  // For raw mcp:// or stdio:// URIs there's no metadata page to scrape.
  if (/^mcp:\/\/|^stdio:\/\//.test(url)) {
    return {
      kind: "mcp-server",
      url,
      name: url,
      summary: "MCP server URI; no canonical metadata page.",
      provenance: {},
      readmeExcerpt: "",
      installSnippet: null,
      qualityFlags: ["unverified-mcp-uri"],
    };
  }

  const ghUrl = await tryGithubFromPage(url).catch(() => null);
  if (ghUrl) {
    const out = await evaluateGithub(ghUrl);
    return { ...out, sourceUrl: url };
  }

  return withCache("mcp-page", url, config.cacheTtl.githubMeta, async () => {
    const res = await fetch(url, {
      headers: { "user-agent": "claude-tool-discovery/0.1" },
    });
    const html = res.ok ? await res.text() : "";
    const $ = cheerio.load(html);
    const title =
      $('meta[property="og:title"]').attr("content") ||
      $("title").text() ||
      url;
    const summary =
      $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      "";
    return {
      kind: "mcp-server",
      url,
      name: title.trim().slice(0, 140),
      summary: summary.trim().slice(0, 400),
      provenance: {},
      readmeExcerpt: "",
      installSnippet: null,
      qualityFlags: html ? [] : ["page-unreachable"],
    };
  });
}
