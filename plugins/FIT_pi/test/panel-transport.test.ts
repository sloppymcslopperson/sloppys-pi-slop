import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { A2uiPanelPayload } from "../src/a2ui.ts";
import { resolvePanelTransport } from "../src/panel-transport.ts";
import {
	PanelUnavailableError,
	requestPanel,
} from "../src/vendor/pixip-panel.ts";

const env = {
	PIXIP_DAEMON_URL: "http://127.0.0.1:8137/",
	PIXIP_SESSION_TOKEN: "secret-token",
};

const payload: A2uiPanelPayload = {
	title: "Demo",
	mode: "a2ui",
	surfaceId: "demo",
	messages: [],
};

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(value), {
		status: 200,
		headers: { "content-type": "application/json" },
		...init,
	});
}

describe("FIT pixip panel adapter", () => {
	it("reports no transport when neither a channel, env pair, nor legacy panel exists", () => {
		assert.equal(resolvePanelTransport({}, { env: {} }), undefined);
		assert.equal(
			resolvePanelTransport({}, { env: { PIXIP_DAEMON_URL: env.PIXIP_DAEMON_URL } }),
			undefined,
		);
		assert.equal(
			resolvePanelTransport({}, { env: { PIXIP_SESSION_TOKEN: env.PIXIP_SESSION_TOKEN } }),
			undefined,
		);
		assert.ok(resolvePanelTransport(undefined, { env }));
	});

	it("lets an injected fake channel override direct env and legacy ui.panel", async () => {
		const calls: Array<{ payload: unknown; signal: AbortSignal | undefined }> = [];
		const controller = new AbortController();
		const channel = {
			async request(received: unknown, options: { signal?: AbortSignal }) {
				calls.push({ payload: received, signal: options.signal });
				return { name: "show", context: { ticketId: "open/00-a.md" } };
			},
		};
		const transport = resolvePanelTransport(
			{
				ui: {
					panel: async () => {
						throw new Error("legacy must not run");
					},
				},
			},
			{
				channel,
				env,
				fetch: () => {
					throw new Error("fetch must not run");
				},
			},
		);
		assert.ok(transport);
		const result = await transport.request(payload, { signal: controller.signal });
		assert.deepEqual(result, { name: "show", context: { ticketId: "open/00-a.md" } });
		assert.deepEqual(calls, [{ payload, signal: controller.signal }]);
	});

	it("uses the direct pixip env endpoint with bearer auth and JSON framing", async () => {
		const requests: Array<{ url: string; init: RequestInit }> = [];
		const fetchImpl: typeof fetch = async (input, init = {}) => {
			const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
			requests.push({ url, init });
			return jsonResponse({ value: { name: "show", context: { ticketId: "open/00-a.md" } } });
		};
		const transport = resolvePanelTransport({}, { env, fetch: fetchImpl });
		assert.ok(transport);
		const result = await transport.request(payload);
		assert.deepEqual(result, { name: "show", context: { ticketId: "open/00-a.md" } });
		assert.equal(requests.length, 1);
		assert.equal(requests[0]?.url, "http://127.0.0.1:8137/api/extension/ui");
		assert.equal(requests[0]?.init.method, "POST");
		const headers = requests[0]?.init.headers as Record<string, string>;
		assert.equal(headers.authorization, "Bearer secret-token");
		assert.equal(headers["content-type"], "application/json");
		assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), {
			method: "panel",
			payload,
		});
	});

	it("maps pixip cancellation, HTTP failures, and malformed responses", async () => {
		const cancelled = resolvePanelTransport(
			{},
			{
				env,
				fetch: async () => jsonResponse({ cancelled: true }),
			},
		);
		assert.ok(cancelled);
		assert.equal(await cancelled.request(payload), undefined);

		const unauthorized = resolvePanelTransport(
			{},
			{
				env,
				fetch: async () => jsonResponse({ error: "unauthorized" }, { status: 401 }),
			},
		);
		assert.ok(unauthorized);
		await assert.rejects(
			() => unauthorized.request(payload),
			(error) =>
				error instanceof Error &&
				/unauthorized \(401\)/.test(error.message) &&
				/unauthorized/.test(error.message),
		);

		const malformed = resolvePanelTransport(
			{},
			{
				env,
				fetch: async () => new Response("not json", { status: 200 }),
			},
		);
		assert.ok(malformed);
		await assert.rejects(
			() => malformed.request(payload),
			(error) => error instanceof Error && /malformed JSON/.test(error.message),
		);
	});

	it("keeps legacy ctx.ui.panel working through the shared client", async () => {
		const seen: Array<{ thisValue: unknown; payload: unknown; opts: unknown }> = [];
		const ui = {
			async panel(received: unknown, opts?: unknown) {
				seen.push({ thisValue: this, payload: received, opts });
				return "legacy-value";
			},
		};
		const transport = resolvePanelTransport({ ui }, { env: {} });
		assert.ok(transport);
		assert.equal(await transport.request(payload), "legacy-value");
		assert.equal(seen.length, 1);
		assert.equal(seen[0]?.thisValue, ui);
		assert.equal(seen[0]?.payload, payload);
	});

	it("still surfaces PanelUnavailableError from the vendored client", async () => {
		await assert.rejects(
			() => requestPanel({}, payload, { env: {} }),
			(error) => error instanceof PanelUnavailableError,
		);
	});
});
