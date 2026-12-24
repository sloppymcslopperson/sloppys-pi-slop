import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import extension from "../src/index.ts";

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) {
		await rm(root, { recursive: true, force: true });
	}
});

interface RegisteredTool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
	promptSnippet?: unknown;
	promptGuidelines?: unknown;
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal: unknown,
		onUpdate: unknown,
		ctx: ExtensionContext,
	) => Promise<ToolResult>;
}

interface ToolResult {
	content: Array<{ type: string; text: string }>;
	details: Record<string, any>;
	isError?: boolean;
}

function makeHarness(root: string) {
	const tools = new Map<string, RegisteredTool>();
	const flags = new Map<string, unknown>();
	const pi = {
		registerFlag(name: string, definition: { default?: unknown }) {
			flags.set(name, definition.default);
		},
		on() {},
		registerTool(tool: RegisteredTool) {
			tools.set(tool.name, tool);
		},
		registerCommand() {},
		registerShortcut() {},
		getFlag(name: string) {
			return flags.get(name);
		},
		sendUserMessage() {},
	} as unknown as ExtensionAPI;
	const ctx = {
		cwd: root,
		mode: "rpc",
		hasUI: true,
		ui: {
			notify() {},
			setStatus() {},
			setFooter() {},
			select: async () => undefined,
		},
	} as unknown as ExtensionContext;

	extension(pi);

	return {
		tools,
		async call(name: string, params: Record<string, unknown>): Promise<ToolResult> {
			const tool = tools.get(name);
			assert.ok(tool, `tool ${name} was registered`);
			return tool.execute("call", params, undefined, undefined, ctx);
		},
	};
}

function collectCommandValues(schema: unknown): string[] {
	const values = new Set<string>();
	const walk = (node: unknown): void => {
		if (!node || typeof node !== "object") return;
		const record = node as Record<string, unknown>;
		if (typeof record.const === "string") values.add(record.const);
		if (Array.isArray(record.enum)) {
			for (const value of record.enum) {
				if (typeof value === "string") values.add(value);
			}
		}
		for (const value of Object.values(record)) {
			if (Array.isArray(value)) value.forEach(walk);
			else walk(value);
		}
	};
	walk(schema);
	return [...values].sort();
}

async function makeRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "fit-tools-"));
	roots.push(root);
	return root;
}

describe("consolidated FIT agent tools", () => {
	it("registers exactly fit_board and fit_ticket with compact schemas", async () => {
		const root = await makeRoot();
		const harness = makeHarness(root);
		assert.deepEqual([...harness.tools.keys()].sort(), ["fit_board", "fit_ticket"]);

		const board = harness.tools.get("fit_board");
		const ticket = harness.tools.get("fit_ticket");
		assert.ok(board);
		assert.ok(ticket);
		assert.equal(board.promptSnippet, undefined);
		assert.equal(board.promptGuidelines, undefined);
		assert.equal(ticket.promptSnippet, undefined);
		assert.equal(ticket.promptGuidelines, undefined);

		const boardParams = board.parameters as {
			required?: string[];
			properties?: Record<string, unknown>;
		};
		const ticketParams = ticket.parameters as {
			required?: string[];
			properties?: Record<string, unknown>;
		};
		assert.deepEqual(boardParams.required, ["command"]);
		assert.deepEqual(ticketParams.required, ["command"]);
		assert.deepEqual(
			collectCommandValues(boardParams.properties?.command),
			["check", "cleanup", "init", "list"],
		);
		assert.deepEqual(
			collectCommandValues(ticketParams.properties?.command),
			["archive", "move", "new", "new_batch", "restore", "show", "update"],
		);

		const surface = `${board.description}\n${ticket.description}\n${JSON.stringify(board.parameters)}\n${JSON.stringify(ticket.parameters)}`;
		assert.doesNotMatch(
			surface,
			/\bfit_(init|list|show|new|new_batch|update|move|cleanup|archive|restore|check)\b/,
		);
		assert.ok(board.description.length < 300);
		assert.ok(ticket.description.length < 450);
	});

	it("dispatches every board and ticket operation through the two tools", async () => {
		const root = await makeRoot();
		const board = join(root, "fit");
		const harness = makeHarness(root);

		const init = await harness.call("fit_board", { command: "init", board });
		assert.equal(init.details.ok, true);
		assert.equal(init.details.strict, false);

		const emptyList = await harness.call("fit_board", { command: "list", board });
		assert.equal(emptyList.details.ok, true);
		assert.equal(emptyList.details.total, 0);

		const created = await harness.call("fit_ticket", {
			command: "new",
			board,
			content: "First task.",
			priority: 0,
		});
		assert.equal(created.details.ok, true);
		assert.equal(created.details.id, "open/00-first-task.md");
		const firstId = created.details.id as string;
		let revision = created.details.revision as string;

		const shown = await harness.call("fit_ticket", {
			command: "show",
			board,
			id: firstId,
		});
		assert.equal(shown.details.ok, true);
		assert.equal(shown.details.revision, revision);

		const updated = await harness.call("fit_ticket", {
			command: "update",
			board,
			id: firstId,
			body: "First task.\n\n### Notes\n\nMore detail.",
			expectedRevision: revision,
		});
		assert.equal(updated.details.ok, true);
		assert.equal(updated.details.changed, true);
		revision = updated.details.revision as string;

		const moved = await harness.call("fit_ticket", {
			command: "move",
			board,
			id: firstId,
			status: "in_progress",
			expectedRevision: revision,
		});
		assert.equal(moved.details.ok, true);
		assert.equal(moved.details.toId, "in_progress/00-first-task.md");

		const batch = await harness.call("fit_ticket", {
			command: "new_batch",
			board,
			tickets: [
				{
					content: "Second task.",
					priority: 1,
					status: "backlog",
					frontmatter: { owner: "alice" },
				},
			],
		});
		assert.equal(batch.details.ok, true);
		assert.equal(batch.details.createdCount, 1);
		const secondId = batch.details.tickets[0].id as string;
		assert.equal(secondId, "backlog/01-second-task.md");

		const closed = await harness.call("fit_ticket", {
			command: "move",
			board,
			id: secondId,
			status: "closed",
		});
		assert.equal(closed.details.ok, true);
		const closedId = closed.details.toId as string;
		const closedRevision = closed.details.revision as string;

		const archived = await harness.call("fit_ticket", {
			command: "archive",
			board,
			id: closedId,
			expectedRevision: closedRevision,
		});
		assert.equal(archived.details.ok, true);
		const recordPath = archived.details.recordPath as string;

		const restored = await harness.call("fit_ticket", {
			command: "restore",
			board,
			id: recordPath,
			status: "open",
		});
		assert.equal(restored.details.ok, true);
		assert.equal(restored.details.id, "open/01-second-task.md");

		const cleanup = await harness.call("fit_board", {
			command: "cleanup",
			board,
			maxLength: 8,
			dryRun: true,
		});
		assert.equal(cleanup.details.ok, true);
		assert.equal(cleanup.details.dryRun, true);
		assert.equal(cleanup.details.maxLength, 8);

		const list = await harness.call("fit_board", {
			command: "list",
			board,
			status: "open",
		});
		assert.equal(list.details.ok, true);
		assert.equal(list.details.listed, 1);

		const checked = await harness.call("fit_board", { command: "check", board });
		assert.equal(checked.details.ok, true);
		assert.equal(checked.details.issueCount, 0);
	});

	it("validates required fields per command and preserves operation errors", async () => {
		const root = await makeRoot();
		const board = join(root, "fit");
		const harness = makeHarness(root);
		await harness.call("fit_board", { command: "init", board });

		const missingId = await harness.call("fit_ticket", {
			command: "show",
			board,
		});
		assert.equal(missingId.isError, true);
		assert.equal(missingId.details.code, "INVALID_ARGUMENTS");
		assert.match(missingId.content[0].text, /requires id/);

		const missingContent = await harness.call("fit_ticket", {
			command: "new",
			board,
		});
		assert.equal(missingContent.isError, true);
		assert.match(missingContent.content[0].text, /requires content/);

		const missingTickets = await harness.call("fit_ticket", {
			command: "new_batch",
			board,
		});
		assert.equal(missingTickets.isError, true);
		assert.match(missingTickets.content[0].text, /requires tickets/);

		const missingStatus = await harness.call("fit_ticket", {
			command: "move",
			board,
			id: "open/00-x.md",
		});
		assert.equal(missingStatus.isError, true);
		assert.match(missingStatus.content[0].text, /requires status/);

		const unknownBoard = await harness.call("fit_board", {
			command: "nope",
			board,
		});
		assert.equal(unknownBoard.isError, true);
		assert.equal(unknownBoard.details.code, "INVALID_ARGUMENTS");
		assert.match(unknownBoard.content[0].text, /Unknown fit_board command/);

		const unknownTicket = await harness.call("fit_ticket", {
			command: "nope",
			board,
		});
		assert.equal(unknownTicket.isError, true);
		assert.match(unknownTicket.content[0].text, /Unknown fit_ticket command/);

		const missingTicket = await harness.call("fit_ticket", {
			command: "show",
			board,
			id: "open/99-missing.md",
		});
		assert.equal(missingTicket.isError, true);
		assert.equal(missingTicket.details.code, "TICKET_NOT_FOUND");

		const created = await harness.call("fit_ticket", {
			command: "new",
			board,
			content: "Stale check.",
		});
		const stale = await harness.call("fit_ticket", {
			command: "update",
			board,
			id: created.details.id,
			body: "New body.",
			expectedRevision: "stale",
		});
		assert.equal(stale.isError, true);
		assert.equal(stale.details.code, "STALE_TICKET");
	});
});
