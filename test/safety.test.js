/**
 * Safety primitives — pure-data tests for refusal logic.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

import {
  assertNoSecretsInPath,
  assertWithinHome,
  pathExists,
  backupFile,
} from "../src/implement/safety.js";

test("assertNoSecretsInPath: refuses .env", () => {
  assert.throws(() => assertNoSecretsInPath("/tmp/.env"), /secret-bearing/);
});

test("assertNoSecretsInPath: refuses .pem", () => {
  assert.throws(() => assertNoSecretsInPath("/tmp/key.pem"), /secret-bearing/);
});

test("assertNoSecretsInPath: refuses credentials.json", () => {
  assert.throws(
    () => assertNoSecretsInPath("/tmp/credentials.json"),
    /secret-bearing/
  );
});

test("assertNoSecretsInPath: allows ordinary files", () => {
  assert.doesNotThrow(() => assertNoSecretsInPath("/tmp/foo.json"));
  assert.doesNotThrow(() => assertNoSecretsInPath("/tmp/.mcp.json"));
});

test("assertWithinHome: refuses /etc/...", () => {
  assert.throws(() => assertWithinHome("/etc/hosts"), /outside home/);
});

test("assertWithinHome: allows ~/...", () => {
  assert.doesNotThrow(() => assertWithinHome(join(homedir(), "x")));
});

test("pathExists + backupFile round-trip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ctd-test-"));
  try {
    const file = join(dir, "f.txt");
    await mkdir(dir, { recursive: true });
    const fs = await import("node:fs/promises");
    await fs.writeFile(file, "hello", "utf8");

    assert.equal(await pathExists(file), true);
    assert.equal(await pathExists(`${file}-missing`), false);

    const backup = await backupFile(file);
    assert.match(backup, /\.bak\.\d+$/);
    assert.equal(await pathExists(backup), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
