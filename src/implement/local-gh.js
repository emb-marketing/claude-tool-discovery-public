/**
 * `git clone <url>` into a target directory under ~/projects.
 *
 * Used for "I want this repo locally so I can read its README" workflows
 * — distinct from `local-skill.js`, which clones into ~/.claude/skills/
 * for Claude Code to discover automatically.
 *
 * step.payload shape:
 *   {
 *     url:         string,
 *     parentDir:   string,    // typically ~/projects; must be under ~
 *     directoryName?: string  // override default basename
 *   }
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

import { assertWithinHome, pathExists } from "./safety.js";

const execFileAsync = promisify(execFile);

function deriveName(url) {
  return basename(url.replace(/\.git$/, ""));
}

export function previewLocalGh(payload) {
  const name = payload.directoryName || deriveName(payload.url);
  return `git clone ${payload.url} → ${join(payload.parentDir, name)}`;
}

export async function executeLocalGh(step, { prompter }) {
  const { url, parentDir } = step.payload;
  const name = step.payload.directoryName || deriveName(url);
  const target = join(parentDir, name);
  assertWithinHome(target);

  if (await pathExists(target)) {
    if (!prompter) {
      throw new Error(`Target already exists: ${target} (non-interactive abort)`);
    }
    const proceed = await prompter.yesNo(
      `${target} already exists. Use a different name?`,
      true
    );
    if (!proceed) return { ok: false, reason: "user-declined-overwrite", target };
    const newName = await prompter.freeText("New directory name", `${name}-2`);
    return executeLocalGh(
      { ...step, payload: { ...step.payload, directoryName: newName } },
      { prompter }
    );
  }

  await mkdir(parentDir, { recursive: true });
  await execFileAsync("git", ["clone", "--depth", "1", url, target], {
    timeout: 60_000,
  });
  return { ok: true, target };
}
