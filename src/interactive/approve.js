/**
 * Final approval gate.
 *
 * Renders the plan, prints it to stdout, then asks: Approve / Revise /
 * Cancel. Revise lets the user toggle individual steps off (skip) or
 * remove them entirely; revise loops until the user is satisfied or
 * cancels.
 *
 * Returns:
 *   { decision: "approved" | "cancelled", plan }
 */

import { renderPlan } from "./plan.js";
import { previewStep } from "../implement/index.js";

const APPROVE_OPTIONS = [
  { value: "approve", label: "Approve and execute (Recommended)" },
  { value: "revise", label: "Revise — toggle or drop steps" },
  { value: "cancel", label: "Cancel — write nothing" },
];

export async function approvePlan(plan, { prompter }) {
  if (plan.steps.length === 0) {
    return { decision: "cancelled", plan };
  }

  while (true) {
    process.stdout.write("\n" + renderPlan(plan) + "\n");

    if (!prompter) {
      // Non-interactive contexts auto-approve; the CLI guards against
      // entering interactive mode without a TTY in the first place.
      return { decision: "approved", plan };
    }

    const choice = await prompter.choose(
      "Decision?",
      APPROVE_OPTIONS.map((o) => ({ label: o.label, value: o.value }))
    );

    if (choice.value === "approve") return { decision: "approved", plan };
    if (choice.value === "cancel") return { decision: "cancelled", plan };
    if (choice.value === "revise") {
      await reviseLoop(plan, prompter);
      // loop back and re-render
    }
  }
}

async function reviseLoop(plan, prompter) {
  while (true) {
    const opts = plan.steps.map((s, i) => ({
      label: `[${s.action === "skip" ? " " : "x"}] ${i + 1}. ${s.preview || s.action}`,
      value: String(i),
    }));
    opts.push({ label: "Done revising", value: "done" });

    const pick = await prompter.choose("Toggle a step (skip/un-skip)", opts);
    if (pick.value === "done") return;

    const idx = Number.parseInt(pick.value, 10);
    if (Number.isFinite(idx) && plan.steps[idx]) {
      const s = plan.steps[idx];
      if (s.action === "skip") {
        // Restore the original action stored on the step (if available).
        if (s._originalAction) {
          s.action = s._originalAction;
          s.preview = previewStep(s);
          delete s._originalAction;
        }
      } else {
        s._originalAction = s.action;
        s.action = "skip";
        s.preview = "Skip (no action).";
      }
    }
  }
}
