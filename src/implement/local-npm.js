/**
 * Run `npm install <pkg>` in a target project directory.
 *
 * Refuses to operate outside ~/projects (defense — npm-install runs
 * lifecycle scripts that can be malicious; we don't want to install
 * arbitrary packages globally as a side effect of a recommendation).
 *
 * step.payload shape:
 *   {
 *     pkg:        string,           // package name (with optional @scope)
 *     projectDir: string,           // absolute path; must be under ~/projects
 *     dev?:       boolean           // --save-dev
 *   }
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { homedir } from "node:os";

import { pathExists } from "./safety.js";

const execFileAsync = promisify(execFile);

function isUnderProjects(dir) {
  const projects = join(homedir(), "projects");
  return dir.startsWith(projects + "/") || dir === projects;
}

export function previewLocalNpm(payload) {
  const flag = payload.dev ? " --save-dev" : "";
  return `npm install ${payload.pkg}${flag} (in ${payload.projectDir})`;
}

export async function executeLocalNpm(step) {
  const { pkg, projectDir, dev } = step.payload;

  if (!isUnderProjects(projectDir)) {
    throw new Error(
      `Refusing to npm install outside ~/projects: ${projectDir}`
    );
  }
  if (!(await pathExists(join(projectDir, "package.json")))) {
    throw new Error(
      `No package.json in ${projectDir}; refusing to npm install`
    );
  }

  const args = ["install"];
  if (dev) args.push("--save-dev");
  args.push("--", pkg);

  const { stdout, stderr } = await execFileAsync("npm", args, {
    cwd: projectDir,
    timeout: 120_000,
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
  });
  return { ok: true, target: projectDir, stdout: stdout.slice(-400), stderr: stderr.slice(-400) };
}
