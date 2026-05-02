/**
 * Implementation plan: the structured artifact the user reviews before
 * installs are executed. Built up step-by-step as the orchestrator walks
 * through candidates and collects answers, then rendered in a single
 * preview screen for approval.
 *
 * Plan schema:
 *
 *   {
 *     createdAt:    ISO string,
 *     inputUrl:     string,
 *     mode:         "explicit" | "inferred" | "mixed" | "direct",
 *     steps: [
 *       {
 *         id:                   string,
 *         action:               "install-local-skill" | "add-mcp-entry-local"
 *                             | "add-mcp-entry-global" | "npm-install-local"
 *                             | "git-clone-local" | "queue-vps-install"
 *                             | "skip",
 *         candidate:            object,         // routed evaluation
 *         decisions:            object,         // answers keyed by question id
 *         target:               string | null,  // human-readable destination
 *         payload:              object,         // action-specific data
 *         requiresConfirmation: boolean,        // ask y/N at execution time
 *         preview:              string,         // one-line summary for approval screen
 *       }
 *     ]
 *   }
 */

export function newPlan({ inputUrl, mode }) {
  return {
    createdAt: new Date().toISOString(),
    inputUrl,
    mode,
    steps: [],
  };
}

export function addStep(plan, step) {
  if (!step.id) step.id = `step-${plan.steps.length + 1}`;
  plan.steps.push(step);
  return plan;
}

const ACTION_LABEL = {
  "install-local-skill": "Install Claude skill (local Mac)",
  "add-mcp-entry-local": "Add MCP entry to project .mcp.json",
  "add-mcp-entry-global": "Add MCP entry to ~/.mcp.json",
  "npm-install-local": "npm install (local Mac)",
  "git-clone-local": "git clone (local Mac)",
  "queue-vps-install": "Queue remote install (internal)",
  "skip": "Skip",
};

/**
 * Render the plan as a Markdown string suitable for both the approval
 * screen and the persisted post-execution report.
 *
 * @param {object} plan
 * @returns {string}
 */
export function renderPlan(plan) {
  const lines = [
    `# Implementation Plan`,
    ``,
    `**Input:** ${plan.inputUrl}`,
    `**Mode:** ${plan.mode}`,
    `**Created:** ${plan.createdAt}`,
    `**Steps:** ${plan.steps.length}`,
    ``,
  ];

  if (plan.steps.length === 0) {
    lines.push(`_No steps to execute._`);
    return lines.join("\n");
  }

  // Summary table
  lines.push(`## Summary`);
  lines.push(``);
  lines.push(`| # | Action | Candidate | Target | Confirm |`);
  lines.push(`|---|---|---|---|---|`);
  plan.steps.forEach((s, i) => {
    const name = (s.candidate?.whatItIs || s.candidate?.name || s.candidate?.url || "?").slice(0, 40);
    const target = (s.target || "—").slice(0, 50);
    const confirm = s.requiresConfirmation ? "yes" : "—";
    lines.push(
      `| ${i + 1} | ${ACTION_LABEL[s.action] || s.action} | ${name} | ${target} | ${confirm} |`
    );
  });
  lines.push(``);

  // Per-step detail
  lines.push(`## Steps`);
  lines.push(``);
  plan.steps.forEach((s, i) => {
    const headline = stepHeadlineForRender(s);
    lines.push(`### ${i + 1}. ${headline}`);
    lines.push(``);
    lines.push(`- **Source:** ${s.candidate?.url || "—"}`);
    if (s.finding) {
      lines.push(
        `- **Artifact:** ${s.finding.artifactKind}${
          s.finding.pathInRepo ? ` — \`${s.finding.pathInRepo}\`` : ""
        }`
      );
    } else {
      lines.push(`- **What:** ${s.candidate?.whatItIs || s.candidate?.name || "—"}`);
    }
    lines.push(`- **Target:** ${s.target || "—"}`);
    lines.push(`- **Preview:** ${s.preview || "—"}`);
    if (s.requiresConfirmation) {
      lines.push(`- **Confirmation required at execution time.**`);
    }
    renderRationale(lines, s);
    if (s.decisions && Object.keys(s.decisions).length > 0) {
      const interesting = Object.entries(s.decisions).filter(
        ([k]) => k !== "audit-auto"
      );
      if (interesting.length > 0) {
        lines.push(`- **Your answers:**`);
        for (const [k, v] of interesting) {
          lines.push(`  - ${k}: \`${v}\``);
        }
      }
    }
    if (s.payload) {
      const payloadStr = JSON.stringify(s.payload, null, 2);
      if (payloadStr !== "{}") {
        lines.push(`- **Payload:**`);
        lines.push("```json");
        lines.push(payloadStr);
        lines.push("```");
      }
    }
    lines.push(``);
  });

  return lines.join("\n");
}

/**
 * Headline for a step in the rendered plan. Combines the step's action
 * label with the audited artifact name when present, so a multi-artifact
 * repo doesn't render N identical "Install Claude skill (local Mac)"
 * headers.
 */
function stepHeadlineForRender(s) {
  const action = ACTION_LABEL[s.action] || s.action;
  if (s.finding?.name) {
    return `${action} — ${s.finding.name}`;
  }
  return action;
}

/**
 * Render the audit's structured rationale. The block flips between
 * "Why implement" and "Why skip" depending on the step's effective
 * action so the user immediately sees the audit's reasoning.
 *
 * No-ops when the step has no rationale attached (legacy / pre-audit
 * callers, or executions where the audit was disabled).
 */
function renderRationale(lines, step) {
  const r = step.rationale;
  if (!r) return;
  const isSkip = step.action === "skip";
  const heading = isSkip ? "Why skip" : "Why implement";
  if (r.summary) {
    lines.push(`- **Audit summary:** ${r.summary}`);
  }
  const proHeader = isSkip ? "Considered for skip" : heading;
  if (Array.isArray(r.pros) && r.pros.length > 0) {
    lines.push(`- **${proHeader}:**`);
    for (const p of r.pros) lines.push(`  - ${p}`);
  }
  if (Array.isArray(r.cons) && r.cons.length > 0) {
    lines.push(`- **${isSkip ? "Why skip" : "Caveats"}:**`);
    for (const c of r.cons) lines.push(`  - ${c}`);
  }
  if (Array.isArray(r.notes) && r.notes.length > 0) {
    lines.push(`- **Notes:**`);
    for (const n of r.notes) lines.push(`  - ${n}`);
  }
}

/**
 * Compact one-line summary for stdout printing during execution
 * ("Step 2/4: Install local skill — adrenaline-receipts").
 */
export function stepHeadline(step, idx, total) {
  const name = step.candidate?.whatItIs || step.candidate?.name || step.candidate?.url;
  return `Step ${idx + 1}/${total}: ${ACTION_LABEL[step.action] || step.action} — ${name}`;
}
