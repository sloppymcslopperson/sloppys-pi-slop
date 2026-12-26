/**
 * Agent-facing prompt fragments for FIT planner mode.
 *
 * These are kept separate from `index.ts` so the planning contract can be
 * unit-tested without registering the extension.
 */

import type { AgentModeAction } from "./config.ts";

/**
 * Added to `/fit work` and `/fit start` when planner mode is already on.
 * Grilling guidance is emitted separately before this, so this text only
 * describes the plan and the stop rule. It must stay silent about grilling so
 * `nogrill` keeps its meaning.
 */
export const AGENT_MODE_PLAN_INSTRUCTION = [
	"Planner mode is on. Before touching code, plan the work for this ticket.",
	"Present the plan in your reply, not in a file: numbered steps, the files or areas to change, how you will verify the work (tests/checks), and any risks or open questions.",
	"Keep it short and easy for a human to follow; the user should be able to execute the plan without you.",
	"Do not create tickets just to represent the plan; only offer follow-up tickets if the scope grows and the user approves a split.",
	"Do not start implementing and do not move or close the ticket. Stop after presenting the plan and wait for the user to turn planner mode off and explicitly confirm before executing it.",
].join(" ");

/**
 * Added to `/fit planner leg`. The command turns planner mode on separately;
 * this text owns the split contract: how many tickets, where they go, how
 * small they must stay, and the stop rule.
 */
export const PLAN_A_LEG_INSTRUCTION = [
	"Plan one leg of work as a short sequence of bite-sized FIT implementation tickets, then one final architecture review ticket; do not implement any of them.",
	"Create 2-7 implementation tickets with `fit_ticket new_batch`, in order. If more than 7 are genuinely needed, ask about splitting into legs; if one ticket fits, say so and leave the umbrella unchanged.",
	"Always add one final review ticket after the implementation tickets. It is extra, not part of the 2-7 implementation cap, and gets the next priority after the last implementation ticket with the short name <prefix>-review so it is worked last.",
	"Put the leg tickets under the open status path for the umbrella's project (the heading above gives the exact destination), with sequential priorities starting at 00. Prefix each short name with as much of the umbrella short name as fits within the 30-character FIT short-name limit, then -p1, -p2, and so on; the review ticket ends in -review.",
	"Record the umbrella on every leg ticket with frontmatter parent: <umbrella-id>.",
	"Keep each leg ticket KISS: a 1-3 sentence summary, then short ### Goal and ### Done when sections, plus a file hint only when you are certain. Do not write a novel-length spec. Each leg ticket gets its own grilling session later, and over-specified planner detail is often wrong.",
	"The review ticket checks only the files this leg changed. Its goal is to find and implement small, safe architecture improvements: deepen shallow modules, improve test seams and testability, and improve locality. Keep tests green and avoid broad rewrites. After those improvements, offer the user a scan for more significant or drastic improvements, but do not create an HTML plan or report unless the user explicitly asks for one.",
	"After the leg tickets exist, append a short ordered list of their ids and one-line goals to the umbrella body with `fit_ticket update`, then close the umbrella with `fit_ticket move` and the latest expectedRevision.",
	"Present the ordered leg in your reply and stop. Do not move any leg ticket to in_progress, and do not start implementing until the user turns planner mode off and explicitly confirms.",
].join(" ");

/** The cost/role framing shared by `/fit grill` prompts. */
export const GRILL_ONLY_MODEL_NOTE =
	"This grilling is being run with a more expensive frontier model, while implementation will be handled later by cheaper models, so make the ticket self-contained enough to implement without re-grilling.";

/** Added to `/fit grill` for a ticket that has not been grilled yet. */
export const GRILL_ONLY_INSTRUCTION = [
	"Only do the grilling part for this ticket: list unclear details (goal, scope, acceptance criteria, files, expected behavior, edge cases, tests, constraints) and ask focused questions in rounds until everything is resolved.",
	"State assumptions and get confirmation if needed.",
	"Record the answers and assumptions in the ticket with `fit_ticket update`, then set `grilled: true` in frontmatter with `fit_ticket update`; split scope growth with `fit_ticket new_batch`.",
	GRILL_ONLY_MODEL_NOTE,
	"Do not present an implementation plan, do not start implementing, and do not move or close the ticket.",
	"Stop after recording the answers and setting `grilled: true`.",
].join(" ");

/** Added to `/fit grill` for a ticket already marked `grilled: true`. */
export const GRILL_ONLY_ALREADY_GRILLED_INSTRUCTION = [
	"This ticket is already marked `grilled: true`.",
	"First tell the user it is already grilled and ask whether to stop or grill only genuine gaps; wait for their answer before asking any questions.",
	"If they choose gaps, review the recorded answers, ask only about genuine new gaps, record any updates with `fit_ticket update`, and leave `grilled: true`. Do not re-ask answered questions.",
	"Split scope growth with `fit_ticket new_batch`.",
	GRILL_ONLY_MODEL_NOTE,
	"Do not present an implementation plan, do not start implementing, and do not move or close the ticket.",
	"Stop after the grilling.",
].join(" ");

/** Added to `/fit grill N` to grill a fixed queue without implementing. */
export const GRILL_ONLY_BATCH_INSTRUCTION = [
	"Only do the grilling part for this fixed queue.",
	"Before any implementation, collect every ticket with `fit_ticket show` and grill the user about every ticket that is not already marked `grilled: true`.",
	"List every unclear detail - goal, scope, acceptance criteria, files, expected behavior, edge cases, tests, and constraints - and ask focused questions in rounds until nothing is unresolved.",
	"Record answers and assumptions in each affected ticket with `fit_ticket update` and set `grilled: true` on every ticket you grill.",
	"For every ticket already marked `grilled: true`, first tell the user it is already grilled and ask whether to stop or grill only genuine gaps; wait for that answer before asking questions about that ticket.",
	"Do not re-ask answered questions. Split scope growth with `fit_ticket new_batch`.",
	GRILL_ONLY_MODEL_NOTE,
	"If the user cancels any question, stop immediately and wait for them to provide more context. Do not assume an answer or continue.",
	"Do not present an implementation plan, do not start implementing, and do not move or close any ticket.",
	"Stop after grilling and recording all answers.",
].join(" ");

/** Added to `/fit planner leg` when grilling is enabled. */
export const PLAN_A_LEG_GRILL_INSTRUCTION = [
	"While grilling, settle the split with the user before creating any tickets: ask how many implementation tickets they want, defaulting to at most 7, and confirm the proposed order, ticket boundaries, and the final review ticket.",
	"If the user cancels a grilling question, stop without creating tickets or closing the umbrella.",
].join(" ");

/**
 * Added to a generated /fit work or /fit start prompt when planner mode was
 * silently enabled before the session's first prompt. The command prompt
 * already carries the ticket plan instruction; this keeps the stop rule close
 * to the ticket handoff without duplicating the full generic reminder.
 */
export const DEFERRED_TICKET_PLANNER_REMINDER = [
	"Planner mode is on. Plan this FIT ticket before touching code, present the plan in your reply, and do not implement, move, or close the ticket until the user turns planner mode off and explicitly confirms.",
].join(" ");

/** Sent when planner mode is turned on after the work prompt was already issued. */
export const LATE_AGENT_MODE_REMINDER = [
	"Planner mode is now on. Before doing any work, plan it and show the plan to the user.",
	"Keep the plan short and easy for a human to follow: numbered steps, files or areas to change, verification/tests, and risks or open questions.",
	"Present the plan in your reply. Do not create tickets just for the plan. Do not start implementing and do not move or close the ticket.",
	"Stop after the plan and wait for the user to turn planner mode off and explicitly confirm before executing it.",
].join(" ");

/**
 * Return the late-activation reminder only for an explicit off -> on
 * transition. Startup, status checks, and turning planner mode off stay silent.
 */
export function lateAgentModeReminder(
	previous: boolean,
	enabled: boolean,
	action: AgentModeAction,
): string | undefined {
	if (action === "status") return undefined;
	if (previous || !enabled) return undefined;
	return LATE_AGENT_MODE_REMINDER;
}

/**
 * Before the session's first prompt, planner activation must not start an
 * agent turn. The reminder is deferred to that first prompt instead.
 */
export function shouldDeferAgentModeReminder(
	previous: boolean,
	enabled: boolean,
	action: AgentModeAction,
	firstPromptSeen: boolean,
): boolean {
	return lateAgentModeReminder(previous, enabled, action) !== undefined && !firstPromptSeen;
}

/** Combine an explicit `/fit planner <text>` prompt with the planner reminder. */
export function plannerPromptWithReminder(text: string): string {
	return `${text}\n\n${LATE_AGENT_MODE_REMINDER}`;
}
