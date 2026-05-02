/**
 * File-tree walker: classify a cloned repo's contents into installable
 * artifacts.
 *
 * Pure I/O — readdir / readFile only. No spawn, no shell. Skips obvious
 * noise directories (node_modules, .git, dist, build).
 *
 * Artifact detection signals:
 *   - SKILL.md (with or without frontmatter)            → skill
 *   - mcp.json at repo root or any sub-tree            → mcp-server
 *   - package.json with `mcp` field or `bin` field      → mcp-server / cli-tool
 *   - commands/<name>.md or .claude/commands/<name>.md → slash-command
 *   - hooks/<name>.{sh,js,py}                          → hook
 *   - agents/<name>.md or .claude/agents/<name>.md     → agent
 *
 * If no Claude-Code-shaped artifacts are detected the orchestrator falls
 * back to `classifyDirectories()` below — one descriptor per top-level
 * directory — so the user still gets per-thing keep/skip findings even on
 * a generic repo (cookbooks, demos, libraries). Only when neither pass
 * yields anything do we emit a single "whole-repo" finding.
 */

// Bumped whenever the artifact / directory classifier output shape changes.
// Used as part of the audit cache key so a schema change invalidates stale
// cached findings.
export const WALK_VERSION = 2;

import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".github",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
]);

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 256 * 1024;

/**
 * Recursively list files under `root`, capped at MAX_FILES. Returns paths
 * relative to root using forward slashes.
 */
export async function listFiles(root) {
  const out = [];
  async function walk(dir) {
    if (out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      if (entry.name.startsWith(".") && SKIP_DIRS.has(entry.name)) continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        out.push(relative(root, full).split(sep).join("/"));
      }
    }
  }
  await walk(root);
  return out;
}

async function readSafe(path, max = MAX_FILE_BYTES) {
  try {
    const s = await stat(path);
    if (s.size > max) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

function parseFrontmatter(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    out[kv[1]] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

function readJsonSafe(raw) {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function nameFromPath(path) {
  const dir = dirname(path);
  if (dir === "." || dir === "") return path.replace(/\.[^.]+$/, "");
  return dir.split("/").pop();
}

/**
 * Classify a list of file paths into artifact descriptors. The walker
 * doesn't make recommendations — only kinds. The audit orchestrator
 * decides the recommendation per finding.
 *
 * @param {string} root      — absolute path of the cloned repo root
 * @param {string[]} files   — relative paths under root (forward-slash)
 * @returns {Promise<Array<{
 *   artifactKind: string,
 *   name: string,
 *   pathInRepo: string,
 *   context: object,        // small blob: frontmatter / package.json snippet / first 2KB of README
 * }>>}
 */
export async function classifyArtifacts(root, files) {
  const artifacts = [];
  const seenSkillDirs = new Set();

  for (const rel of files) {
    const lower = rel.toLowerCase();
    const base = rel.split("/").pop();

    // ---- Skills (one finding per directory containing SKILL.md) -----
    if (base === "SKILL.md" || base === "skill.md") {
      const dir = dirname(rel);
      if (seenSkillDirs.has(dir)) continue;
      seenSkillDirs.add(dir);
      const raw = await readSafe(join(root, rel));
      const fm = parseFrontmatter(raw);
      artifacts.push({
        artifactKind: "skill",
        name: fm?.name || (dir === "." ? "root-skill" : dir.split("/").pop()),
        pathInRepo: dir === "." ? "" : dir,
        context: {
          frontmatter: fm,
          excerpt: (raw || "").slice(0, 1500),
        },
      });
      continue;
    }

    // ---- MCP via mcp.json -------------------------------------------
    if (base === "mcp.json" || base === ".mcp.json") {
      const raw = await readSafe(join(root, rel));
      const json = readJsonSafe(raw);
      artifacts.push({
        artifactKind: "mcp-server",
        name: nameFromPath(rel) || "mcp-server",
        pathInRepo: dirname(rel) === "." ? "" : dirname(rel),
        context: {
          mcpJson: json,
          excerpt: (raw || "").slice(0, 1500),
        },
      });
      continue;
    }

    // ---- package.json: classify as mcp-server / cli-tool / npm ------
    if (base === "package.json" && !rel.includes("/node_modules/")) {
      const raw = await readSafe(join(root, rel));
      const json = readJsonSafe(raw);
      if (!json) continue;

      const isMcp =
        json.mcp != null ||
        (typeof json.description === "string" && /\bmcp server\b/i.test(json.description)) ||
        Object.keys(json.dependencies || {}).some((d) => d.startsWith("@modelcontextprotocol/"));
      const hasBin = json.bin != null;

      if (isMcp) {
        artifacts.push({
          artifactKind: "mcp-server",
          name: json.name || nameFromPath(rel),
          pathInRepo: dirname(rel) === "." ? "" : dirname(rel),
          context: { packageJson: { name: json.name, description: json.description, bin: json.bin } },
        });
        continue;
      }
      if (hasBin) {
        artifacts.push({
          artifactKind: "cli-tool",
          name: json.name || nameFromPath(rel),
          pathInRepo: dirname(rel) === "." ? "" : dirname(rel),
          context: { packageJson: { name: json.name, description: json.description, bin: json.bin } },
        });
        continue;
      }
    }

    // ---- Slash commands ---------------------------------------------
    if (
      lower.match(/^(\.claude\/)?commands\/[^/]+\.md$/) ||
      lower.match(/^plugins\/[^/]+\/commands\/[^/]+\.md$/)
    ) {
      const raw = await readSafe(join(root, rel));
      const fm = parseFrontmatter(raw);
      artifacts.push({
        artifactKind: "slash-command",
        name: fm?.name || base.replace(/\.md$/, ""),
        pathInRepo: rel,
        context: { frontmatter: fm, excerpt: (raw || "").slice(0, 800) },
      });
      continue;
    }

    // ---- Agents -----------------------------------------------------
    if (
      lower.match(/^(\.claude\/)?agents\/[^/]+\.md$/) ||
      lower.match(/^plugins\/[^/]+\/agents\/[^/]+\.md$/)
    ) {
      const raw = await readSafe(join(root, rel));
      const fm = parseFrontmatter(raw);
      artifacts.push({
        artifactKind: "agent",
        name: fm?.name || base.replace(/\.md$/, ""),
        pathInRepo: rel,
        context: { frontmatter: fm, excerpt: (raw || "").slice(0, 800) },
      });
      continue;
    }

    // ---- Hooks ------------------------------------------------------
    if (lower.match(/^(\.claude\/)?hooks\/[^/]+\.(sh|js|py|ts)$/)) {
      const raw = await readSafe(join(root, rel), 64 * 1024);
      artifacts.push({
        artifactKind: "hook",
        name: base.replace(/\.[^.]+$/, ""),
        pathInRepo: rel,
        context: { excerpt: (raw || "").slice(0, 800) },
      });
      continue;
    }
  }

  return artifacts;
}

// Top-level dirs we never surface as findings — they're either build
// output, VCS metadata, or virtual environments. Stricter than SKIP_DIRS
// because that set is for the file walker; here we're deciding whether
// to *show* the directory to the user.
const TOP_DIR_NEVER_SURFACE = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
]);

// Heuristic recommendations for well-known directory names. Drives the
// deterministic finding's recommendation/confidence when the LLM is
// unavailable (or in --dry mode). Lowercased keys.
const DIR_DEFAULT_HINT = {
  // Hard skip — clearly not for end-user install.
  ".github":   { rec: "skip", confidence: 0.9, note: "GitHub config (issue templates, CI workflows) — not for install." },
  tests:       { rec: "skip", confidence: 0.9, note: "Test suite — not for end-user install." },
  test:        { rec: "skip", confidence: 0.9, note: "Test suite — not for end-user install." },
  __tests__:   { rec: "skip", confidence: 0.9, note: "Test suite — not for end-user install." },
  spec:        { rec: "skip", confidence: 0.85, note: "Spec/test files — not for end-user install." },
  // Documentation — read but rarely install.
  docs:        { rec: "ambiguous", confidence: 0.7, note: "Documentation — read but rarely install." },
  doc:         { rec: "ambiguous", confidence: 0.7, note: "Documentation — read but rarely install." },
  // Cherry-pick territory — the user picks individual notebooks/examples.
  examples:    { rec: "ambiguous", confidence: 0.6, note: "Reference examples — cherry-pick what you need, don't bulk-install." },
  example:     { rec: "ambiguous", confidence: 0.6, note: "Reference example — cherry-pick what you need." },
  cookbooks:   { rec: "ambiguous", confidence: 0.6, note: "Recipe-style notebooks — cherry-pick. Run individually rather than bulk-install." },
  cookbook:    { rec: "ambiguous", confidence: 0.6, note: "Recipe-style notebook — cherry-pick." },
  notebooks:   { rec: "ambiguous", confidence: 0.6, note: "Jupyter notebooks — read or run individually." },
  tutorials:   { rec: "ambiguous", confidence: 0.6, note: "Tutorials — cherry-pick what helps." },
  lessons:     { rec: "ambiguous", confidence: 0.6, note: "Lesson material — cherry-pick what helps." },
  samples:     { rec: "ambiguous", confidence: 0.6, note: "Code samples — cherry-pick." },
  demos:       { rec: "ambiguous", confidence: 0.6, note: "Demo code — cherry-pick what helps." },
  tool_use:    { rec: "ambiguous", confidence: 0.6, note: "Tool-use examples — cherry-pick." },
  misc:        { rec: "ambiguous", confidence: 0.55, note: "Miscellaneous — skim before pulling." },
  // Library / source — ambiguous since the user must decide whether to install the whole repo.
  src:         { rec: "ambiguous", confidence: 0.55, note: "Library source — clone the whole repo if you actually want to use it." },
  source:      { rec: "ambiguous", confidence: 0.55, note: "Library source — clone the whole repo if you actually want to use it." },
  lib:         { rec: "ambiguous", confidence: 0.55, note: "Library code — clone the whole repo if you actually want to use it." },
  app:         { rec: "ambiguous", confidence: 0.55, note: "Application source — usually clone the whole repo." },
  scripts:     { rec: "ambiguous", confidence: 0.6, note: "Utility scripts — cherry-pick or clone." },
  bin:         { rec: "ambiguous", confidence: 0.6, note: "Executables — cherry-pick or clone." },
  tools:       { rec: "ambiguous", confidence: 0.6, note: "Utility tools — cherry-pick or clone." },
  // Claude-Code-adjacent dirs that don't already match an artifact pattern.
  ".claude":   { rec: "ambiguous", confidence: 0.65, note: "Claude Code config (commands/agents/hooks) — review before installing." },
  skills:      { rec: "ambiguous", confidence: 0.65, note: "Skills directory — usually multiple skills inside." },
  plugins:     { rec: "ambiguous", confidence: 0.6, note: "Plugins — cherry-pick or install whole." },
};

/**
 * Walk only the top-level directories of the repo and emit one descriptor
 * per dir. Used as a secondary classifier when `classifyArtifacts()`
 * returns 0 — gives the user per-thing keep/skip guidance for repos that
 * aren't shaped like Claude Code skills/MCPs (cookbooks, demos, libraries).
 *
 * Each descriptor carries a `defaultRecommendation` + `defaultNote` that
 * the deterministic finding builder uses; the LLM rationale (when
 * available) overrides both.
 *
 * @param {string} root              — absolute path of the cloned repo root
 * @param {object} signals           — output of `readRepoSignals`
 * @param {{ maxDirs?: number }} [opts]
 */
export async function classifyDirectories(root, signals, opts = {}) {
  const maxDirs = opts.maxDirs ?? 12;
  const out = [];

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }

  const dirEntries = entries
    .filter((e) => e.isDirectory())
    .filter((e) => !TOP_DIR_NEVER_SURFACE.has(e.name))
    .filter((e) => !SKIP_DIRS.has(e.name));

  for (const entry of dirEntries) {
    if (out.length >= maxDirs) break;
    const name = entry.name;
    const dirPath = join(root, name);

    let childPreview = [];
    let childCount = 0;
    try {
      const ents = await readdir(dirPath, { withFileTypes: true });
      childCount = ents.length;
      childPreview = ents.slice(0, 8).map((e) => `${e.name}${e.isDirectory() ? "/" : ""}`);
    } catch {
      // unreadable — keep going with empty preview
    }

    const hint = DIR_DEFAULT_HINT[name.toLowerCase()];
    out.push({
      artifactKind: "directory",
      name,
      pathInRepo: name,
      context: {
        defaultRecommendation: hint?.rec || "ambiguous",
        defaultConfidence: hint?.confidence ?? 0.55,
        defaultNote:
          hint?.note ||
          `Top-level directory \`${name}/\` — purpose unclear from name; skim contents.`,
        childCount,
        childPreview,
        excerpt: childPreview.join("\n"),
        repoSignals: signals,
      },
    });
  }

  return out;
}

/**
 * Look for top-level signals that affect the rationale even when no
 * artifact is detected. Currently: README excerpt and LICENSE presence.
 */
export async function readRepoSignals(root, files) {
  const readmePath = files.find((f) => /^readme(\.md|\.markdown|\.rst|\.txt)?$/i.test(f));
  const licensePath = files.find((f) => /^license(\.md|\.txt)?$/i.test(f));
  const readme = readmePath ? await readSafe(join(root, readmePath), 16 * 1024) : null;
  return {
    hasLicense: !!licensePath,
    licensePath,
    readme: readme ? readme.slice(0, 4000) : null,
    fileCount: files.length,
  };
}
