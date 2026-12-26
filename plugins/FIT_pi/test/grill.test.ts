import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import extension, {
	buildGrillMessage,
	buildGrillRunMessage,
	parseGrillFlags,
} from "../src/index.ts";
import {
	createTicket,
	initBoard,
	listTickets,
	moveTicket,
	readTicket,
	updateTicket,
	type Ticket,
} from "../src/fit.ts";
import {
	DEFERRED_TICKET_PLANNER_REMINDER,
	GRILL_ONLY_ALREADY_GRILLED_INSTRUCTION,
	GRILL_ONLY_BATCH_INSTRUCTION,
	GRILL_ONLY_INSTRUCTION,
	GRILL_ONLY_MODEL_NOTE,
	LATE_AGENT_MODE_REMINDER,
} from "../src/prompt.ts";

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Harness {
	board: string;
	sent: string[];
	notices: Array<{ message: string; level?: string }>;
	statuses: Map<string, string | undefined>;
	command(args: string): Promise<void>;
}

async function makeHarness(): Promise<Harness> {
	const root = await mkdtemp(join(tmpdir(), "fit-grill-"));
	roots.push(root);
	const board = join(root, "fit");
	await initBoard(board);

	const commands = new Map<
		string,
		{ handler: (args: string, ctx: ExtensionContext) => Promise<void> }
	>();
	const flags = new Map<string, unknown>();
	const sent: string[] = [];
	const notices: Array<{ message: string; level?: string }> = [];
	const statuses = new Map<string, string | undefined>();

	const pi = {
		registerFlag(name: string, definition: { default?: unknown }) {
			flags.set(name, definition.default);
		},
		on() {},
		registerTool() {},
		registerCommand(
			name: string,
			command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> },
		) {
			commands.set(name, command);
		},
		registerShortcut() {},
		getFlag(name: string) {
			return flags.get(name);
		},
		sendUserMessage(text: string) {
			sent.push(text);
		},
	} as unknown as ExtensionAPI;

	const ctx = {
		cwd: root,
		mode: "rpc",
		hasUI: true,
		ui: {
			notify(message: string, level?: string) {
				notices.push({ message, level });
			},
			setStatus(key: string, value?: string) {
				statuses.set(key, value);
			},
			setFooter() {},
			select: async () => undefined,
		},
	} as unknown as ExtensionContext;

	extension(pi);

	return {
		board,
		sent,
		notices,
		statuses,
		async command(args: string) {
			const command = commands.get("fit");
			assert.ok(command, "fit command was registered");
			await command.handler(args, ctx);
		},
	};
}

function ticket(id: string, title: string): Ticket {
	const filename = id.split("/").pop() ?? id;
	const name = filename.replace(/\.md$/, "");
	return {
		id,
		path: `/board/${id}`,
		status: id.split("/")[0] ?? "",
		subdir: id.split("/").slice(1, -1).join("/"),
		filename,
		name,
		shortName: name.replace(/^\d{2}-/, ""),
		displayName: title,
		project: null,
		priority: 0,
		title,
		bodyChars: title.length,
		content: title,
		revision: `${id}-rev`,
		frontmatterRaw: null,
		frontmatter: {},
		body: title,
	};
}

function expectFitError(fn: () => unknown, code: string): void {
	assert.throws(fn, (error: unknown) => {
		assert.ok(error instanceof Error, `expected Error, got ${String(error)}`);
		assert.equal((error as { code?: string }).code, code);
		return true;
	});
}

describe("grill flag parsing", () => {
	it("parses an optional count or ticket text", () => {
		assert.deepEqual(parseGrillFlags([]), { count: undefined, rest: [] });
		assert.deepEqual(parseGrillFlags(["2"]), { count: 2, rest: [] });
		assert.deepEqual(parseGrillFlags(["Fix", "the", "typo"]), {
			count: undefined,
			rest: ["Fix", "the", "typo"],
		});
		assert.deepEqual(parseGrillFlags(["Fix", "review", "later"]), {
			count: undefined,
			rest: ["Fix", "review", "later"],
		});
	});

	it("rejects counts combined with text and invalid counts", () => {
		expectFitError(() => parseGrillFlags(["2", "Fix", "it"]), "INVALID_ARGUMENTS");
		expectFitError(() => parseGrillFlags(["0"]), "INVALID_ARGUMENTS");
		expectFitError(() => parseGrillFlags(["-1"]), "INVALID_ARGUMENTS");
		expectFitError(() => parseGrillFlags(["2", "3"]), "INVALID_FLAG");
	});

	it("rejects nogrill, review, and autocommit flags", () => {
		for (const flag of ["nogrill", "no-grill", "review", "autocommit", "true"]) {
			expectFitError(() => parseGrillFlags([flag, "Fix", "it"]), "INVALID_ARGUMENTS");
		}
	});
});

describe("grill prompts", () => {
	it("asks for grilling only and records grilled: true", () => {
		const text = buildGrillMessage(ticket("in_progress/00-fix.md", "Fix"), "open/00-fix.md");
		assert.match(text, /Grill only on FIT ticket in_progress\/00-fix\.md/);
		assert.match(text, /promoted open\/00-fix\.md -> in_progress\/00-fix\.md/);
		assert.ok(text.includes(GRILL_ONLY_INSTRUCTION));
		assert.doesNotMatch(text, /skill/i);
		assert.match(text, /goal, scope, acceptance criteria, files, expected behavior, edge cases, tests, constraints/);
		assert.match(text, /set `grilled: true`/);
		assert.ok(text.includes(GRILL_ONLY_MODEL_NOTE));
		assert.match(text, /more expensive frontier model/);
		assert.match(text, /cheaper models/);
		assert.match(text, /Do not present an implementation plan/);
		assert.doesNotMatch(text, /Present the plan in your reply/);
	});

	it("asks how to proceed when a ticket is already grilled", () => {
		const already = ticket("in_progress/00-fix.md", "Fix");
		already.frontmatter = { grilled: true };
		const text = buildGrillMessage(already, undefined);
		assert.ok(text.includes(GRILL_ONLY_ALREADY_GRILLED_INSTRUCTION));
		assert.match(text, /already marked `grilled: true`/);
		assert.match(text, /tell the user it is already grilled and ask whether to stop or grill only genuine gaps/);
		assert.match(text, /wait for their answer before asking any questions/);
		assert.match(text, /Do not re-ask answered questions/);
	});

	it("builds a fixed queue grill-only prompt", () => {
		const text = buildGrillRunMessage(
			[
				ticket("in_progress/00-first.md", "First"),
				ticket("open/01-second.md", "Second"),
			],
			3,
			"/repo/fit",
		);
		assert.match(text, /fixed queue of 3/);
		assert.match(text, /in_progress\/00-first\.md/);
		assert.match(text, /open\/01-second\.md/);
		assert.match(text, /Only 2 of 3 requested tickets could be queued/);
		assert.ok(text.includes(GRILL_ONLY_BATCH_INSTRUCTION));
		assert.match(text, /already marked `grilled: true`/);
		assert.match(text, /do not move or close any ticket/);
		assert.doesNotMatch(text, /Present the plan in your reply/);
	});
});

describe("/fit grill command", () => {
	it("creates, starts, turns on planner mode, and sends a grill-only prompt", async () => {
		const harness = await makeHarness();

		await harness.command("grill Fix the typo in the README.");

		const tickets = await listTickets(harness.board);
		assert.equal(tickets.length, 1);
		assert.equal(tickets[0]!.status, "in_progress");
		const saved = await readTicket(harness.board, tickets[0]!.id);
		assert.match(saved.body, /Fix the typo in the README\./);
		assert.ok(harness.statuses.get("fit-plan"));
		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0], /Grill only on FIT ticket/);
		assert.match(harness.sent[0], /frontier model/);
		assert.match(harness.sent[0], /set `grilled: true`/);
		assert.doesNotMatch(harness.sent[0], /Present the plan in your reply/);
		assert.ok(!harness.sent[0].includes(DEFERRED_TICKET_PLANNER_REMINDER));
		assert.ok(!harness.sent[0].includes(LATE_AGENT_MODE_REMINDER));
	});

	it("uses the current in_progress ticket or promotes the next open ticket with no text", async () => {
		const harness = await makeHarness();
		const created = await createTicket({ board: harness.board, content: "Existing open", slug: "existing-open" });

		await harness.command("grill");

		const saved = await readTicket(harness.board, created.ticket.id.replace("open/", "in_progress/"));
		assert.equal(saved.status, "in_progress");
		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0], /Grill only on FIT ticket in_progress\/00-existing-open\.md/);
		assert.ok(!harness.sent[0].includes(GRILL_ONLY_ALREADY_GRILLED_INSTRUCTION));
	});

	it("grills a fixed queue for a numeric count", async () => {
		const harness = await makeHarness();
		await createTicket({ board: harness.board, content: "First item", slug: "first-item" });
		await createTicket({ board: harness.board, content: "Second item", slug: "second-item" });

		await harness.command("grill 2");

		const tickets = await listTickets(harness.board);
		assert.equal(tickets.filter((item) => item.status === "in_progress").length, 1);
		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0], /fixed queue of 2/);
		assert.match(harness.sent[0], /first-item/);
		assert.match(harness.sent[0], /second-item/);
		assert.match(harness.sent[0], /Grill only for 2 FIT tickets/);
	});

	it("skips already-grilled tickets and picks the next ungrilled ticket in the queue", async () => {
		const harness = await makeHarness();
		const done = await createTicket({ board: harness.board, content: "Done grilling", slug: "done-grilling" });
		const moved = await moveTicket({ board: harness.board, id: done.ticket.id, status: "in_progress" });
		await updateTicket({
			board: harness.board,
			id: moved.toId,
			set: { grilled: true },
			expectedRevision: moved.ticket.revision,
		});
		const next = await createTicket({ board: harness.board, content: "Next to grill", slug: "next-to-grill" });

		await harness.command("grill");

		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0], new RegExp(`Grill only on FIT ticket open/\\d{2}-next-to-grill\\.md`));
		assert.match(harness.sent[0], /Keep this ticket in open while you grill/);
		assert.ok(!harness.sent[0].includes(done.ticket.filename));
		const saved = await readTicket(harness.board, next.ticket.id);
		assert.equal(saved.status, "open");
	});

	it("selects the next ungrilled tickets for a numeric count", async () => {
		const harness = await makeHarness();
		const done = await createTicket({ board: harness.board, content: "Done grilling", slug: "done-grilling" });
		await updateTicket({
			board: harness.board,
			id: done.ticket.id,
			set: { grilled: true },
			expectedRevision: done.ticket.revision,
		});
		const second = await createTicket({ board: harness.board, content: "Second item", slug: "second-item" });
		const third = await createTicket({ board: harness.board, content: "Third item", slug: "third-item" });

		await harness.command("grill 2");

		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0], /fixed queue of 2/);
		assert.ok(harness.sent[0].includes(second.ticket.filename));
		assert.ok(harness.sent[0].includes(third.ticket.filename));
		assert.ok(!harness.sent[0].includes(done.ticket.filename));
	});

	it("reports when every queued ticket is already grilled", async () => {
		const harness = await makeHarness();
		const done = await createTicket({ board: harness.board, content: "Done grilling", slug: "done-grilling" });
		await updateTicket({
			board: harness.board,
			id: done.ticket.id,
			set: { grilled: true },
			expectedRevision: done.ticket.revision,
		});

		await harness.command("grill");
		let last = harness.notices[harness.notices.length - 1]!;
		assert.equal(last.level, "error");
		assert.match(last.message, /No ungrilled ticket to grill/);

		await harness.command("grill 2");
		last = harness.notices[harness.notices.length - 1]!;
		assert.equal(last.level, "error");
		assert.match(last.message, /No ungrilled in_progress, open, or confirmed backlog ticket to grill/);
		assert.equal(harness.sent.length, 0);
	});

	it("rejects nogrill, review, autocommit, and count with text", async () => {
		const harness = await makeHarness();

		for (const args of [
			"grill nogrill Fix it",
			"grill review Fix it",
			"grill autocommit Fix it",
			"grill 2 Fix it",
		]) {
			await harness.command(args);
			const last = harness.notices[harness.notices.length - 1]!;
			assert.equal(last.level, "error");
			assert.match(last.message, /Usage: \/fit grill \[N\] \[text\]/);
		}
		assert.equal((await listTickets(harness.board)).length, 0);
		assert.equal(harness.sent.length, 0);
	});

	it("documents the command in /fit help", async () => {
		const harness = await makeHarness();

		await harness.command("help");

		assert.match(harness.notices[0]!.message, /\/fit grill \[N\] \[text\]/);
	});
});
