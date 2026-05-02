/**
 * Safety primitives shared by every executor.
 *
 *   - assertNoSecretsInPath(path)  — refuse to operate on .env, *.key, etc.
 *   - assertWithinHome(path)       — refuse paths outside the user's home (defense in depth)
 *   - pathExists(path)             — boolean
 *   - backupFile(path)             — copy to <path>.bak.<ts>; returns backup path
 *   - confirmOrAbort(prompter, label, requiresConfirmation) — prompt y/N when needed
 */

import { copyFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

const FORBIDDEN_PATH_PATTERNS = [
  /\.env(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /credentials\.json$/i,
  /token\.json$/i,
  /client_secret.*\.json$/i,
  /service-account.*\.json$/i,
];

export function assertNoSecretsInPath(path) {
  for (const re of FORBIDDEN_PATH_PATTERNS) {
    if (re.test(path)) {
      throw new Error(
        `Refusing to operate on a secret-bearing path: ${path}`
      );
    }
  }
}

export function assertWithinHome(path) {
  const abs = resolve(path);
  const home = homedir();
  if (!abs.startsWith(home + "/") && abs !== home) {
    throw new Error(
      `Refusing to operate outside home: ${abs}`
    );
  }
}

export async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function backupFile(path) {
  const backup = `${path}.bak.${Date.now()}`;
  await copyFile(path, backup);
  return backup;
}

/**
 * If the step requires confirmation and we're interactive, prompt y/N.
 * Returns true if the user approved (or no confirmation was needed).
 */
export async function confirmOrAbort(prompter, label, requiresConfirmation) {
  if (!requiresConfirmation) return true;
  if (!prompter) return false;
  return prompter.yesNo(`Confirm: ${label}`, false);
}
