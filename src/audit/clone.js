/**
 * Shallow-clone helper for the deep audit.
 *
 * Safety primitives:
 *   - Uses node:child_process.spawn with an argv array — no shell
 *     interpolation. The repo URL is built from validated owner/repo,
 *     and passed as a discrete argv entry.
 *   - Hard timeout via the spawn's own timeout option (default 30s).
 *   - After clone, computes total size and aborts if it exceeds the cap.
 *   - Cleans up the tmp directory unconditionally via the returned
 *     `cleanup()` callback. Caller must always invoke it (use try/finally).
 *   - NEVER runs `npm install`, `node`, or any code from the cloned tree.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Compute the byte size of a directory tree by walking it.
 * Caps the walk early if it goes above `cap` bytes.
 */
async function dirSize(root, cap) {
  let total = 0;
  async function walk(dir) {
    if (total > cap) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (total > cap) return;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        await walk(p);
      } else if (e.isFile()) {
        try {
          const s = await stat(p);
          total += s.size;
        } catch {
          // ignore
        }
      }
    }
  }
  await walk(root);
  return total;
}

/**
 * Build the canonical https clone URL for an owner/repo pair. We
 * deliberately ignore any user-supplied URL string and reconstruct from
 * the parsed components — defense in depth against argv smuggling.
 */
export function buildCloneUrl(owner, repo) {
  const safe = (s) => /^[A-Za-z0-9._-]+$/.test(s);
  if (!safe(owner) || !safe(repo)) {
    throw new Error(`Refusing to clone: unsafe owner/repo (${owner}/${repo})`);
  }
  return `https://github.com/${owner}/${repo}.git`;
}

/**
 * Run `git clone` via spawn (argv array, no shell), with a hard timeout.
 * Resolves on exit code 0; rejects otherwise.
 */
function runGitClone(url, dir, timeoutMs) {
  return new Promise((resolveP, rejectP) => {
    const child = spawn(
      "git",
      ["clone", "--depth=1", "--single-branch", "--no-tags", "--quiet", url, dir],
      { stdio: ["ignore", "ignore", "pipe"] }
    );

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 4096) stderr = stderr.slice(-4096);
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      rejectP(err);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolveP();
      else if (signal === "SIGKILL")
        rejectP(new Error(`git clone timed out after ${timeoutMs}ms`));
      else rejectP(new Error(`git clone exit ${code}: ${stderr.slice(0, 200)}`));
    });
  });
}

/**
 * Shallow-clone a GitHub repo into a fresh tmp directory.
 *
 * @param {{ owner: string, repo: string, timeoutMs?: number, maxBytes?: number }} opts
 * @returns {Promise<{ path: string, cleanup: () => Promise<void> }>}
 */
export async function shallowCloneGithub({
  owner,
  repo,
  timeoutMs = 30_000,
  maxBytes = 100 * 1024 * 1024,
}) {
  const url = buildCloneUrl(owner, repo);
  const dir = await mkdtemp(join(tmpdir(), `ctd-audit-${owner}-${repo}-`));

  const cleanup = async () => {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  };

  try {
    await runGitClone(url, dir, timeoutMs);
  } catch (err) {
    await cleanup();
    throw new Error(`git clone failed: ${String(err.message || err).slice(0, 200)}`);
  }

  const size = await dirSize(dir, maxBytes + 1);
  if (size > maxBytes) {
    await cleanup();
    throw new Error(
      `repo too large: ${(size / 1024 / 1024).toFixed(1)} MB > ${(maxBytes / 1024 / 1024).toFixed(0)} MB cap`
    );
  }

  return { path: dir, cleanup };
}
