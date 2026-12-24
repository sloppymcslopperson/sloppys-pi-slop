/**
 * AGENTS.md integration for FIT boards.
 *
 * `fit_board init` owns only the marked FIT block. Everything outside the markers is
 * preserved so a project can keep its own agent instructions.
 */

export const FIT_AGENTS_BEGIN = "<!-- fit:begin -->";
export const FIT_AGENTS_END = "<!-- fit:end -->";

export const FIT_AGENTS_SECTION = [
	FIT_AGENTS_BEGIN,
	"## FIT tickets",
	"",
	"Tickets are Markdown files under `fit/open/`, `fit/in_progress/`, `fit/backlog/`,",
	"and `fit/closed/`. Directory = status; filename = `NN-short-name.md` (priority",
	"`00` to `99`; unique short-name identity across the board).",
	"",
	"Mode: absent `fit/STRICT` = Basic; quoted spec version = Strict. Read",
	"[AGENT_SPEC.md](AGENT_SPEC.md) before working a Strict board.",
	"",
	"Tools: `fit_board` (`init`, `list`, `check`, `cleanup`) and `fit_ticket` (`show`,",
	"`new`, `new_batch`, `update`, `move`, `archive`, `restore`).",
	"",
	"Workflow: use `fit_board list` for exact ids, `fit_ticket show` before mutations,",
	"and pass `expectedRevision` to update/move/archive. At most one ticket may be in",
	"`in_progress` per checkout. Body: 1-3 sentence summary, then `###` sections.",
	"Close with `fit_ticket move`; use `fit_ticket archive`/`restore` for archived records.",
	"",
	"Guardrails: prefer these tools over direct manipulation; do not read ticket files",
	"unless needed; never guess or fuzzy-match ids; re-read if a ticket changed.",
	FIT_AGENTS_END,
].join("\n");

export interface MergedAgents {
	content: string;
	changed: boolean;
}

/**
 * Merge the managed FIT section into an existing AGENTS.md body.
 *
 * - No file: produce a new file containing the section.
 * - Existing file without markers: append the section.
 * - Existing file with markers: replace only the marked block.
 */
export function mergeAgentsContent(existing: string | null): MergedAgents {
	const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
	const section = FIT_AGENTS_SECTION.replace(/\n/g, eol);
	if (existing === null) return { content: `${section}${eol}`, changed: true };

	const begin = existing.indexOf(FIT_AGENTS_BEGIN);
	const end =
		begin === -1
			? -1
			: existing.indexOf(FIT_AGENTS_END, begin + FIT_AGENTS_BEGIN.length);
	if (begin !== -1 && end !== -1) {
		const next =
			existing.slice(0, begin) +
			section +
			existing.slice(end + FIT_AGENTS_END.length);
		return { content: next, changed: next !== existing };
	}

	const trimmed = existing.replace(/\s+$/, "");
	const content = trimmed
		? `${trimmed}${eol}${eol}${section}${eol}`
		: `${section}${eol}`;
	return { content, changed: true };
}
