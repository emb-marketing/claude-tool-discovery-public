/**
 * Interactive prompt primitives. Thin wrapper around node:readline so tests
 * can mock the input source.
 *
 * Public surface:
 *   - createPrompt({ input, output })        — returns a Prompter
 *   - Prompter.choose(question, options)     — single-select from a list
 *   - Prompter.yesNo(question, default)      — y/N or Y/n
 *   - Prompter.freeText(question, default)   — free-form string
 *   - Prompter.close()                       — release the readline interface
 *
 * Tests pass a fake input stream that yields scripted lines. Production
 * uses process.stdin / process.stdout. Non-tty stdin (pipes, redirects)
 * is detected upstream — this module assumes whoever calls it knows
 * stdin is interactive.
 */

import readline from "node:readline";

export function createPrompt({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, output, terminal: !!output.isTTY });

  function ask(prompt) {
    return new Promise((resolve) => rl.question(prompt, resolve));
  }

  async function choose(question, options) {
    if (!Array.isArray(options) || options.length < 2) {
      throw new Error("choose requires at least 2 options");
    }
    while (true) {
      output.write(`\n${question}\n`);
      options.forEach((o, i) => {
        const label = typeof o === "string" ? o : o.label;
        const note = typeof o === "string" ? "" : (o.description ? ` — ${o.description}` : "");
        output.write(`  ${i + 1}) ${label}${note}\n`);
      });
      const raw = (await ask(`Choose 1-${options.length}: `)).trim();
      const n = Number.parseInt(raw, 10);
      if (Number.isFinite(n) && n >= 1 && n <= options.length) {
        const opt = options[n - 1];
        return typeof opt === "string" ? { value: opt, label: opt } : opt;
      }
      output.write(`Invalid choice. Enter a number 1-${options.length}.\n`);
    }
  }

  async function yesNo(question, defaultValue = false) {
    const hint = defaultValue ? "Y/n" : "y/N";
    while (true) {
      const raw = (await ask(`${question} [${hint}] `)).trim().toLowerCase();
      if (raw === "") return defaultValue;
      if (["y", "yes"].includes(raw)) return true;
      if (["n", "no"].includes(raw)) return false;
      output.write(`Please answer y or n.\n`);
    }
  }

  async function freeText(question, defaultValue = "") {
    const hint = defaultValue ? ` [${defaultValue}]` : "";
    const raw = (await ask(`${question}${hint}: `)).trim();
    return raw === "" ? defaultValue : raw;
  }

  function close() {
    rl.close();
  }

  return { choose, yesNo, freeText, close };
}

/**
 * Test helper. Returns a Prompter whose answers are pre-scripted.
 * Each `responses` entry is consumed in order. Each call type
 * (choose/yesNo/freeText) just pulls the next response.
 *
 *   const p = createScriptedPrompt(["1", "y", "my-skill-name"]);
 */
export function createScriptedPrompt(responses) {
  const queue = [...responses];
  function next() {
    if (queue.length === 0) {
      throw new Error("scripted prompt exhausted: more questions than responses");
    }
    return queue.shift();
  }

  return {
    async choose(_question, options) {
      const raw = next();
      const n = Number.parseInt(raw, 10);
      if (!Number.isFinite(n) || n < 1 || n > options.length) {
        throw new Error(`scripted choice out of range: ${raw}`);
      }
      const opt = options[n - 1];
      return typeof opt === "string" ? { value: opt, label: opt } : opt;
    },
    async yesNo(_question, defaultValue = false) {
      const raw = String(next()).toLowerCase();
      if (raw === "") return defaultValue;
      return ["y", "yes", "true", "1"].includes(raw);
    },
    async freeText(_question, defaultValue = "") {
      const raw = next();
      return raw === "" ? defaultValue : raw;
    },
    close() {},
  };
}

/**
 * Detect whether the current stdin is a real interactive TTY.
 * Used by the CLI to refuse interactive mode when piped or redirected.
 */
export function isInteractiveTty() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}
