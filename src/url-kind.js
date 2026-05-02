/**
 * Detect the kind of input URL.
 *
 * Returns one of:
 *   - "instagram"          — IG post / reel; needs the full media pipeline
 *   - "youtube"            — YT video / short / youtu.be link; media pipeline
 *   - "facebook"           — FB post / video / reel / fb.watch; media pipeline
 *   - "github"             — github.com/owner/repo (or /tree/, /blob/)
 *   - "npm"                — npmjs.com/package/...
 *   - "anthropic-skill"    — Anthropic skill catalog page
 *   - "mcp-server"         — modelcontextprotocol.io server pages or known indexes
 *   - "unknown"            — fall through to manual handling
 *
 * Used by `src/index.js` to dispatch between the media pipeline (full chain)
 * and the direct-evaluation pipeline (Evaluator → Router → Audit → Reporter).
 */

const IG_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
]);

const YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const FB_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
  "fb.watch",
]);

const GITHUB_HOSTS = new Set([
  "github.com",
  "www.github.com",
]);

const NPM_HOSTS = new Set([
  "npmjs.com",
  "www.npmjs.com",
]);

const ANTHROPIC_HOSTS = new Set([
  "anthropic.com",
  "www.anthropic.com",
  "docs.anthropic.com",
  "claude.ai",
  "www.claude.ai",
]);

const MCP_HOSTS = new Set([
  "modelcontextprotocol.io",
  "www.modelcontextprotocol.io",
  "mcp-server-finder.com",
  "smithery.ai",
]);

/**
 * @param {string} input — a URL string
 * @returns {{ kind: string, normalized: string, parsed: URL | null }}
 */
export function urlKind(input) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { kind: "unknown", normalized: input, parsed: null };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (IG_HOSTS.has(host) && /^\/(p|reel|tv)\//.test(path)) {
    return { kind: "instagram", normalized: parsed.toString(), parsed };
  }

  if (YT_HOSTS.has(host)) {
    // youtu.be/<id>
    if (host === "youtu.be" && /^\/[\w-]{6,}/.test(path)) {
      return { kind: "youtube", normalized: parsed.toString(), parsed };
    }
    // youtube.com/watch?v=<id>
    if (path === "/watch" && parsed.searchParams.get("v")) {
      return { kind: "youtube", normalized: parsed.toString(), parsed };
    }
    // youtube.com/shorts/<id>, /live/<id>, /embed/<id>
    if (/^\/(shorts|live|embed)\/[\w-]{6,}/.test(path)) {
      return { kind: "youtube", normalized: parsed.toString(), parsed };
    }
  }

  if (FB_HOSTS.has(host)) {
    // fb.watch/<id>
    if (host === "fb.watch" && /^\/[\w-]+/.test(path)) {
      return { kind: "facebook", normalized: parsed.toString(), parsed };
    }
    // facebook.com/<user>/posts/<id>, /<user>/videos/<id>, /reel/<id>,
    // /watch/?v=, /story.php?story_fbid=, /share/p/<id>, /share/v/<id>,
    // /share/r/<id>, /permalink.php?story_fbid=
    const FB_PATH_RE = /^\/(?:[^/]+\/(?:posts|videos)\/|reel\/|watch\/?$|share\/[pvr]\/|story\.php|permalink\.php)/;
    if (FB_PATH_RE.test(path) || (path === "/watch" && parsed.searchParams.get("v")) || parsed.searchParams.get("story_fbid")) {
      return { kind: "facebook", normalized: parsed.toString(), parsed };
    }
  }

  if (GITHUB_HOSTS.has(host) && /^\/[^/]+\/[^/]+/.test(path)) {
    return { kind: "github", normalized: parsed.toString(), parsed };
  }

  if (NPM_HOSTS.has(host) && /^\/package\//.test(path)) {
    return { kind: "npm", normalized: parsed.toString(), parsed };
  }

  if (ANTHROPIC_HOSTS.has(host) && /skill/i.test(path)) {
    return { kind: "anthropic-skill", normalized: parsed.toString(), parsed };
  }

  if (MCP_HOSTS.has(host)) {
    return { kind: "mcp-server", normalized: parsed.toString(), parsed };
  }

  return { kind: "unknown", normalized: parsed.toString(), parsed };
}

/**
 * For GitHub URLs, pull `{ owner, repo }` from the path.
 * Strips trailing /tree/<branch>, /blob/<...>, etc.
 */
export function parseGithubUrl(url) {
  const { parsed } = urlKind(url);
  if (!parsed) return null;
  const m = parsed.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/|$)/);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

/**
 * For npm package URLs, pull the package name (handles scoped packages).
 */
export function parseNpmUrl(url) {
  const { parsed } = urlKind(url);
  if (!parsed) return null;
  const m = parsed.pathname.match(/^\/package\/(@[^/]+\/[^/]+|[^/]+)/);
  return m ? { pkg: decodeURIComponent(m[1]) } : null;
}

/**
 * For YouTube URLs, pull the canonical 11-char video ID.
 *
 * Handles youtube.com/watch?v=, youtu.be/, /shorts/, /live/, /embed/.
 * Whitelist-validates the ID so it's safe to hand to spawn'd binaries
 * (yt-dlp) and to use as a cache key.
 *
 * @param {string} url
 * @returns {{ videoId: string } | null}
 */
export function parseYouTubeUrl(url) {
  const { parsed } = urlKind(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();

  let id = null;
  if (host === "youtu.be") {
    id = parsed.pathname.slice(1).split("/")[0] || null;
  } else if (parsed.pathname === "/watch") {
    id = parsed.searchParams.get("v");
  } else {
    const m = parsed.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/);
    if (m) id = m[1];
  }

  if (!id) return null;
  // YT video IDs are 11 chars, [A-Za-z0-9_-]. Be slightly lenient on length
  // (some legacy/internal IDs vary) but stay strict on charset to keep this
  // safe for spawn argv.
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(id)) return null;
  return { videoId: id };
}

/**
 * For Facebook URLs, classify into post / video / reel / unknown and pull
 * whatever id is available. Used by the FB fetcher chain to pick endpoints
 * and for cache keys. Returns null if the URL doesn't look like one of
 * the supported FB shapes.
 *
 * @param {string} url
 * @returns {{ kind: "post"|"video"|"reel"|"watch"|"share"|"story", id: string | null } | null}
 */
export function parseFacebookUrl(url) {
  const { parsed } = urlKind(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (host === "fb.watch") {
    const m = path.match(/^\/([\w-]+)/);
    return { kind: "watch", id: m?.[1] || null };
  }

  let m = path.match(/^\/[^/]+\/posts\/([\w.-]+)/);
  if (m) return { kind: "post", id: m[1] };

  m = path.match(/^\/[^/]+\/videos\/([\w.-]+)/);
  if (m) return { kind: "video", id: m[1] };

  m = path.match(/^\/reel\/([\w.-]+)/);
  if (m) return { kind: "reel", id: m[1] };

  m = path.match(/^\/share\/([pvr])\/([\w.-]+)/);
  if (m) {
    const kind = m[1] === "p" ? "post" : m[1] === "v" ? "video" : "reel";
    return { kind, id: m[2] };
  }

  if (path === "/watch") {
    return { kind: "watch", id: parsed.searchParams.get("v") };
  }

  if (parsed.searchParams.get("story_fbid")) {
    return { kind: "story", id: parsed.searchParams.get("story_fbid") };
  }

  return null;
}
