import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import extension, { type FitExtensionOptions } from "../src/index.ts";
import type { A2uiPanelPayload } from "../src/a2ui.ts";
import { createTicket, initBoard, listTickets, readTicket } from "../src/fit.ts";
import { BOARD_GRILL_ACTION } from "../src/board-surface.ts";
import { NEW_TICKET_SUBMIT } from "../src/new-ticket-surface.ts";
import { PanelUnavailableError } from "../src/vendor/pixip-panel.ts";

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) {
		await rm(root, { recursive: true, force: true });
	}
});

const ENV = {
	PIXIP_DAEMON_URL: "http://pixip.test/",
	PIXIP_SESSION_TOKEN: "test-token",
};

interface BoardFixture {
	root: string;
	board: string;
	ticketId: string;
}

async function makeBoard(): Promise<BoardFixture> {
	const root = await mkdtemp(join(tmpdir(), "fit-panel-commands-"));
	roots.push(root);
	const board = join(root, "fit");
	await initBoard(board);
	const created = await createTicket({
		board,
		status: "open",
		priority: 0,
		content: "Demo ticket.\n\n### Notes\n\nBody.",
	});
	return { root, board, ticketId: created.ticket.id };
}

interface Harness {
	notices: Array<{ message: string; level?: string }>;
	sent: string[];
	command(args: string): Promise<void>;
}

function makeHarness(root: string, options: FitExtensionOptions): Harness {
	const commands = new Map<
		string,
		{ handler: (args: string, ctx: ExtensionContext) => Promise<void> }
	>();
	const flags = new Map<string, unknown>();
	const notices: Array<{ message: string; level?: string }> = [];
	const sent: string[] = [];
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
			setStatus() {},
			setFooter() {},
			select: async () => undefined,
		},
	} as unknown as ExtensionContext;

	extension(pi, options);

	return {
		notices,
		sent,
		async command(args: string) {
			const command = commands.get("fit");
			assert.ok(command, "fit command was registered");
			await command.handler(args, ctx);
		},
	};
}

interface RecordedChannelCall {
	payload: A2uiPanelPayload;
	signal: AbortSignal | undefined;
}

function fakeChannel(
	respond: (payload: A2uiPanelPayload, index: number) => unknown,
): {
	channel: { request(payload: unknown, opts: { signal?: AbortSignal }): Promise<unknown> };
	calls: RecordedChannelCall[];
} {
	const calls: RecordedChannelCall[] = [];
	return {
		calls,
		channel: {
			async request(payload, opts) {
				const typed = payload as A2uiPanelPayload;
				calls.push({ payload: typed, signal: opts.signal });
				return respond(typed, calls.length);
			},
		},
	};
}

function fakePixipFetch(
	respond: (payload: A2uiPanelPayload) => unknown,
): {
	fetchImpl: typeof fetch;
	calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }>;
} {
	const calls: Array<{
		url: string;
		init: RequestInit;
		body: Record<string, unknown>;
	}> = [];
	const fetchImpl: typeof fetch = async (input, init = {}) => {
		const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		calls.push({ url, init, body });
		const payload = body["payload"] as A2uiPanelPayload;
		return new Response(JSON.stringify({ value: respond(payload) }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	return { fetchImpl, calls };
}

describe("FIT A2UI command panel transport", () => {
	it("drives board, detail, new-ticket, and action continuation through an injected channel", async () => {
		const { root, board, ticketId } = await makeBoard();
		let next: (payload: A2uiPanelPayload, index: number) => unknown = () => ({
			name: "cancel",
		});
		const { channel, calls } = fakeChannel((payload, index) => next(payload, index));
		const harness = makeHarness(root, { panel: { channel } });

		await harness.command("list");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.payload.surfaceId, "fit_board");
		assert.equal(calls[0]?.payload.mode, "a2ui");
		assert.equal(harness.notices.length, 0);

		calls.length = 0;
		await harness.command("show demo");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.payload.surfaceId, "fit_ticket");
		assert.match(calls[0]?.payload.title ?? "", new RegExp(ticketId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.equal(harness.notices.length, 0);

		calls.length = 0;
		next = (_payload, index) =>
			index === 1
				? { name: "show", context: { ticketId } }
				: { name: "cancel" };
		await harness.command("list");
		assert.deepEqual(
			calls.map((call) => call.payload.surfaceId),
			["fit_board", "fit_ticket"],
		);

		calls.length = 0;
		next = () => ({
			name: NEW_TICKET_SUBMIT,
			context: {
				status: "open",
				priority: "0",
				title: "created-from-panel",
				body: "Created from panel.",
			},
		});
		await harness.command("new");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.payload.surfaceId, "fit_new_ticket");
		assert.ok(
			harness.notices.some((notice) =>
				/^Created: open\/00-created-from-panel\.md$/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
		const created = await listTickets(board);
		const newTicket = created.find((ticket) => ticket.shortName === "created-from-panel");
		assert.ok(newTicket);
		assert.match((await readTicket(board, newTicket.id)).body, /Created from panel\./);
	});

	it("starts a grill-only handoff from the board Grill selected action", async () => {
		const { root, board, ticketId } = await makeBoard();
		const { channel, calls } = fakeChannel((_payload, index) =>
			index === 1
				? {
						name: BOARD_GRILL_ACTION,
						context: { selected_0: true },
					}
				: { name: "cancel" },
		);
		const harness = makeHarness(root, { panel: { channel } });

		await harness.command("list");

		assert.equal(calls.length, 1);
		assert.equal(harness.sent.length, 1);
		assert.match(harness.sent[0]!, /Grill only on FIT ticket/);
		assert.match(harness.sent[0]!, /frontier model/);
		assert.ok(!harness.sent[0]!.includes("Present the plan in your reply"));
		const saved = await readTicket(board, ticketId.replace("open/", "in_progress/"));
		assert.equal(saved.status, "in_progress");
	});

	it("drives board, detail, and new-ticket through pixip env with fake fetch", async () => {
		const { root, board, ticketId } = await makeBoard();
		const { fetchImpl, calls } = fakePixipFetch((payload) => {
			if (payload.surfaceId === "fit_new_ticket") {
				return {
					name: NEW_TICKET_SUBMIT,
					context: {
						status: "open",
						priority: "0",
						title: "env-created-ticket",
						body: "Created through the direct pixip channel.",
					},
				};
			}
			return { name: "cancel" };
		});
		const harness = makeHarness(root, {
			panel: { env: ENV, fetch: fetchImpl },
		});

		await harness.command("list");
		await harness.command("show demo");
		await harness.command("new");

		assert.deepEqual(
			calls.map((call) => (call.body["payload"] as A2uiPanelPayload).surfaceId),
			["fit_board", "fit_ticket", "fit_new_ticket"],
		);
		for (const call of calls) {
			assert.equal(call.url, "http://pixip.test/api/extension/ui");
			assert.equal(call.init.method, "POST");
			const headers = call.init.headers as Record<string, string>;
			assert.equal(headers.authorization, "Bearer test-token");
			assert.equal(call.body["method"], "panel");
		}
		const created = await listTickets(board);
		assert.ok(created.some((ticket) => ticket.id === "open/00-env-created-ticket.md"));
		assert.ok(created.some((ticket) => ticket.id === ticketId));
	});

	it("keeps text/list/show/new fallbacks when no panel transport exists", async () => {
		const { root, board } = await makeBoard();
		const harness = makeHarness(root, { panel: { env: {} } });

		await harness.command("list");
		assert.ok(
			harness.notices.some((notice) => notice.message.includes("Demo ticket.")),
			harness.notices.map((notice) => notice.message).join("\n"),
		);

		harness.notices.length = 0;
		await harness.command("show demo");
		assert.ok(
			harness.notices.some((notice) => /Demo ticket\./.test(notice.message)),
			harness.notices.map((notice) => notice.message).join("\n"),
		);

		harness.notices.length = 0;
		await harness.command("new");
		assert.ok(
			harness.notices.some((notice) =>
				/Usage: \/fit new \[status\] \[priority\] <text>/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
	});

	it("falls back to the text command path when the panel fails mid-flow", async () => {
		const { root } = await makeBoard();
		const { channel } = fakeChannel(() => {
			throw new Error("channel unavailable");
		});
		const harness = makeHarness(root, { panel: { channel } });

		await harness.command("list");
		assert.ok(
			harness.notices.some(
				(notice) =>
					notice.level === "error" &&
					/The FIT board panel failed: .*channel unavailable/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
		assert.ok(
			harness.notices.some((notice) => /Demo ticket\./.test(notice.message)),
			harness.notices.map((notice) => notice.message).join("\n"),
		);

		harness.notices.length = 0;
		await harness.command("show demo");
		assert.ok(
			harness.notices.some(
				(notice) =>
					notice.level === "error" &&
					/The FIT ticket panel failed: .*channel unavailable/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
		assert.ok(
			harness.notices.some((notice) => /Demo ticket\./.test(notice.message)),
			harness.notices.map((notice) => notice.message).join("\n"),
		);

		harness.notices.length = 0;
		await harness.command("new");
		assert.ok(
			harness.notices.some(
				(notice) =>
					notice.level === "error" &&
					/The FIT new-ticket panel failed: .*channel unavailable/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
		assert.ok(
			harness.notices.some((notice) =>
				/Usage: \/fit new \[status\] \[priority\] <text>/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
	});

	it("treats a transport that disappears mid-flow as unavailable and falls back", async () => {
		const { root } = await makeBoard();
		const { channel } = fakeChannel(() => {
			throw new PanelUnavailableError("gone");
		});
		const harness = makeHarness(root, { panel: { channel } });

		await harness.command("list");
		assert.ok(
			harness.notices.some(
				(notice) =>
					notice.level === "warning" && /no longer provides an A2UI panel/.test(notice.message),
			),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
		assert.ok(
			harness.notices.some((notice) => /Demo ticket\./.test(notice.message)),
			harness.notices.map((notice) => notice.message).join("\n"),
		);
	});
});
