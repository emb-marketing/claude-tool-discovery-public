/**
 * Install a Claude skill locally on the Mac.
 *
 * v0.2 strategy: clone the GitHub repo (or use an already-cloned source)
 * into ~/.claude/skills/<name>/ for global, or <project>/.claude/skills/<name>/
 * for per-project. Doesn't run any npm install or build steps — those
 * stay manual until v0.3.
 *
 * The README from the source repo is preserved; the skill must contain a
 * top-level SKILL.md or the executor flags it as "non-conformant" and
 * surfaces a warning rather than silently failing.
 *
 * step.payload shape:
 *   {
 *     scope:     "global" | "project",
 *     skillName: string,
 *     projectDir?: string,        // required when scope === "project"
 *     sourceUrl: string           // GitHub URL — passed to git clone
 *   }
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

import {
  assertNoSecretsInPath,
  assertWithinHome,
  backupFile,
  pathExists,
} from "./safety.js";

const execFileAsync = promisify(execFile);

function targetDir(payload) {
  if (payload.scope === "global") {
    return join(homedir(), ".claude", "skills", payload.skillName);
  }
  if (payload.scope === "project" && payload.projectDir) {
    return join(payload.projectDir, ".claude", "skills", payload.skillName);
  }
  throw new Error(`Invalid skill payload: ${JSON.stringify(payload)}`);
}

export function previewLocalSkill(payload) {
  return `git clone ${payload.sourceUrl} → ${targetDir(payload)}`;
}

export async function executeLocalSkill(step, { prompter }) {
  const dir = targetDir(step.payload);
  assertNoSecretsInPath(dir);
  assertWithinHome(dir);

  const exists = await pathExists(dir);
  if (exists) {
    if (!prompter) {
      throw new Error(`Target already exists: ${dir} (non-interactive abort)`);
    }
    const overwrite = await prompter.yesNo(
      `Target ${dir} already exists. Replace it?`,
      false
    );
    if (!overwrite) return { ok: false, reason: "user-declined-overwrite", target: dir };
    const backup = await backupFile(dir).catch(() => null);
    await rm(dir, { recursive: true, force: true });
    if (backup) console.log(`  ↳ existing tree backed up to ${backup}`);
  }

  await mkdir(join(dir, ".."), { recursive: true });

  // Clone shallow into target directory.
  await execFileAsync("git", ["clone", "--depth", "1", step.payload.sourceUrl, dir], {
    timeout: 60_000,
  });

  // Detect skill conformance — top-level SKILL.md required.
  const entries = await readdir(dir);
  const hasSkillMd = entries.some((e) => e.toLowerCase() === "skill.md");
  return {
    ok: true,
    target: dir,
    warning: hasSkillMd ? null : "no top-level SKILL.md found; manual review needed",
  };
}
