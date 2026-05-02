/**
 * npm package evaluation. Pulls metadata from the public registry — last
 * publish, license, repository link, weekly downloads.
 */

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";
import { parseNpmUrl } from "../url-kind.js";

async function fetchRegistry(pkg) {
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkg)}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`npm registry ${res.status} for ${pkg}`);
  return res.json();
}

async function fetchDownloads(pkg) {
  const url = `https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(pkg)}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) return null;
  return res.json();
}

function flags({ data, latest }) {
  const out = [];
  if (!latest?.license) out.push("no-license");
  const ts = data.time?.[data["dist-tags"]?.latest];
  if (ts) {
    const days = (Date.now() - Date.parse(ts)) / (1000 * 60 * 60 * 24);
    if (days > 365) out.push("stale-12mo");
  }
  if (!data.repository) out.push("no-repo-link");
  return out;
}

export async function evaluateNpm(url) {
  const parsed = parseNpmUrl(url);
  if (!parsed) throw new Error(`Not a recognizable npm URL: ${url}`);
  const { pkg } = parsed;

  return withCache("npm-meta", pkg, config.cacheTtl.npmMeta, async () => {
    const data = await fetchRegistry(pkg);
    const latestTag = data["dist-tags"]?.latest;
    const latest = latestTag ? data.versions?.[latestTag] : null;
    const downloads = await fetchDownloads(pkg).catch(() => null);

    return {
      kind: "npm",
      url: `https://www.npmjs.com/package/${pkg}`,
      name: pkg,
      summary: data.description || latest?.description || "",
      provenance: {
        latestVersion: latestTag,
        license: latest?.license || null,
        repository: latest?.repository?.url || data.repository?.url || null,
        homepage: data.homepage || null,
        weeklyDownloads: downloads?.downloads ?? null,
        lastPublish: data.time?.[latestTag] || null,
        keywords: data.keywords || [],
      },
      readmeExcerpt: (data.readme || "").slice(0, 1200),
      installSnippet: `npm install ${pkg}`,
      qualityFlags: flags({ data, latest }),
    };
  });
}
