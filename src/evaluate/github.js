/**
 * Fetch GitHub repo metadata + README excerpt and detect quality flags.
 *
 * Pulls just enough to inform routing — stars, last push, license, README
 * snippet, topics. Don't fetch the entire tree; we just need signal.
 */

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";
import { parseGithubUrl } from "../url-kind.js";

const API = "https://api.github.com";

function ghHeaders() {
  const h = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "claude-tool-discovery/0.1",
  };
  if (config.githubToken) h.authorization = `Bearer ${config.githubToken}`;
  return h;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: ghHeaders() });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GH ${res.status} ${url}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchReadme(owner, repo) {
  // README endpoint returns base64 in `content` plus an `html_url` for raw access.
  try {
    const meta = await fetchJson(`${API}/repos/${owner}/${repo}/readme`);
    if (meta?.content) {
      const decoded = Buffer.from(meta.content, "base64").toString("utf8");
      return decoded.slice(0, 8000);
    }
    return "";
  } catch {
    return "";
  }
}

function extractInstallSnippet(readme) {
  if (!readme) return null;
  // Heuristic: find the first fenced bash/shell block under an "install" or "setup" section.
  const lower = readme.toLowerCase();
  const idx = lower.search(/##+ \s*(install|installation|getting started|setup|usage)/);
  const start = idx >= 0 ? idx : 0;
  const slice = readme.slice(start, start + 4000);
  const m = slice.match(/```(?:bash|sh|shell|zsh)?\s*\n([\s\S]*?)\n```/);
  if (m) return m[1].trim().slice(0, 600);
  return null;
}

function deriveQualityFlags({ repo, readme }) {
  const flags = [];
  if (!repo.license || !repo.license.spdx_id) flags.push("no-license");
  if (repo.archived) flags.push("archived");
  if (repo.disabled) flags.push("disabled");

  const pushedAt = Date.parse(repo.pushed_at || "");
  if (Number.isFinite(pushedAt)) {
    const days = (Date.now() - pushedAt) / (1000 * 60 * 60 * 24);
    if (days > 365) flags.push("stale-12mo");
    else if (days > 180) flags.push("quiet-6mo");
  }
  if (repo.fork && repo.parent && repo.size === repo.parent.size) {
    flags.push("inactive-fork");
  }
  if (!readme || readme.length < 200) flags.push("thin-readme");
  return flags;
}

/**
 * Evaluate a GitHub URL.
 *
 * @param {string} url
 * @returns {Promise<object>} — see src/evaluate/index.js for shape
 */
export async function evaluateGithub(url) {
  const parsed = parseGithubUrl(url);
  if (!parsed) {
    throw new Error(`Not a recognizable GitHub URL: ${url}`);
  }
  const { owner, repo } = parsed;

  return withCache("github-meta", `${owner}/${repo}`, config.cacheTtl.githubMeta, async () => {
    const repoData = await fetchJson(`${API}/repos/${owner}/${repo}`);
    const readme = await fetchReadme(owner, repo);
    const installSnippet = extractInstallSnippet(readme);
    const flags = deriveQualityFlags({ repo: repoData, readme });

    return {
      kind: "github",
      url: `https://github.com/${owner}/${repo}`,
      name: repoData.name,
      fullName: repoData.full_name,
      summary: repoData.description || "",
      provenance: {
        owner: repoData.owner?.login || owner,
        ownerType: repoData.owner?.type || null,
        stars: repoData.stargazers_count,
        forks: repoData.forks_count,
        openIssues: repoData.open_issues_count,
        license: repoData.license?.spdx_id || null,
        lastCommit: repoData.pushed_at,
        topics: repoData.topics || [],
        defaultBranch: repoData.default_branch,
        primaryLanguage: repoData.language,
      },
      readmeExcerpt: readme.slice(0, 1200),
      installSnippet,
      qualityFlags: flags,
    };
  });
}
