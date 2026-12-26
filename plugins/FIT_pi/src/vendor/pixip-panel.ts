/**
 * Vendored copy of the shared `pixip-panel` client.
 *
 * Upstream source: pixip repository `extensions/pixip-panel/src/index.ts`.
 * Keep this file unmodified apart from this header so FIT can consume the
 * shared URL/token/HTTP behavior without requiring the separate pixip checkout
 * at runtime. Pixip-specific integration lives in `../panel-transport.ts`.
 */

/**
 * Generic blocking panel client for Pi extensions.
 *
 * The payload is opaque: this package never inspects, validates or transforms
 * it, and never knows whether a panel renders A2UI, a form, or anything else.
 * Transport resolution is fixed and never falls back after a transport has
 * been selected, so a failed request cannot double-show a panel:
 *
 * 1. injected `PanelChannel`
 * 2. direct pixip endpoint (`PIXIP_DAEMON_URL` + `PIXIP_SESSION_TOKEN`)
 * 3. legacy `ctx.ui.panel(payload, { signal })`
 * 4. `PanelUnavailableError`
 */

export type PanelEnv = Record<string, string | undefined>;

export interface PanelChannelOptions {
	signal?: AbortSignal;
}

/** Injected transport for tests or alternate hosts. */
export interface PanelChannel {
	request(payload: unknown, opts: PanelChannelOptions): Promise<unknown>;
}

export interface PanelRequestOptions {
	signal?: AbortSignal;
	channel?: PanelChannel;
	env?: PanelEnv;
	fetch?: typeof fetch;
	daemonUrl?: string;
	sessionToken?: string;
}

export interface LegacyPanelUi {
	panel?: (payload: unknown, opts?: { signal?: AbortSignal }) => Promise<unknown>;
}

export interface PanelContext {
	ui?: LegacyPanelUi;
}

export type PanelTransportErrorKind = "http" | "network" | "invalid-response" | "aborted";

/** No transport is available for this context and environment. */
export class PanelUnavailableError extends Error {
	constructor(message = "No panel transport is available in this host.") {
		super(message);
		this.name = "PanelUnavailableError";
	}
}

/** A selected transport failed; distinct from capability absence. */
export class PanelTransportError extends Error {
	readonly kind: PanelTransportErrorKind;
	readonly status?: number;

	constructor(kind: PanelTransportErrorKind, message: string, options: { status?: number; cause?: unknown } = {}) {
		super(message, options.cause === undefined ? undefined : { cause: options.cause });
		this.name = "PanelTransportError";
		this.kind = kind;
		this.status = options.status;
	}
}

type ResolvedTransport =
	| { kind: "channel"; channel: PanelChannel }
	| { kind: "direct"; daemonUrl: string; sessionToken: string }
	| { kind: "legacy"; ui: LegacyPanelUi; panel: NonNullable<LegacyPanelUi["panel"]> };

function optionOrEnv(override: string | undefined, envValue: string | undefined): string | undefined {
	const raw = override !== undefined ? override : envValue;
	const trimmed = raw?.trim();
	return trimmed ? trimmed : undefined;
}

function resolveTransport(ctx: PanelContext | undefined, opts: PanelRequestOptions): ResolvedTransport | undefined {
	if (opts.channel && typeof opts.channel.request === "function") {
		return { kind: "channel", channel: opts.channel };
	}

	const env = opts.env ?? process.env;
	const daemonUrl = optionOrEnv(opts.daemonUrl, env["PIXIP_DAEMON_URL"]);
	const sessionToken = optionOrEnv(opts.sessionToken, env["PIXIP_SESSION_TOKEN"]);
	if (daemonUrl && sessionToken) return { kind: "direct", daemonUrl, sessionToken };

	const ui = ctx?.ui;
	if (ui && typeof ui.panel === "function") return { kind: "legacy", ui, panel: ui.panel };
	return undefined;
}

/** True when requestPanel would select a transport for this context/options. */
export function hasPanelTransport(ctx: PanelContext | undefined, opts: PanelRequestOptions = {}): boolean {
	return resolveTransport(ctx, opts) !== undefined;
}

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof DOMException && error.name === "AbortError") ||
		(error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
	);
}

function cancelled(signal: AbortSignal | undefined, error: unknown): boolean {
	return signal?.aborted === true || isAbortError(error);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function wrapFailure(error: unknown, signal: AbortSignal | undefined, context: string): never | undefined {
	if (cancelled(signal, error)) return undefined;
	if (error instanceof PanelTransportError || error instanceof PanelUnavailableError) throw error;
	throw new PanelTransportError("network", `${context}: ${errorMessage(error)}`, { cause: error });
}

function directUrl(daemonUrl: string): URL {
	const base = daemonUrl.endsWith("/") ? daemonUrl : `${daemonUrl}/`;
	return new URL("api/extension/ui", base);
}

function httpFailure(status: number, text: string): PanelTransportError {
	let detail = "";
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const value = (parsed as Record<string, unknown>)["error"];
			if (typeof value === "string") detail = value;
		}
	} catch {
		// Non-JSON error bodies still map to the HTTP status below.
	}
	const label =
		status === 401
			? "panel request unauthorized (401)"
			: status === 404
				? "panel surface not found (404)"
				: status === 409
					? "panel session is not live (409)"
					: status === 413
						? "panel request too large (413)"
						: `panel request failed (${status})`;
	return new PanelTransportError("http", detail ? `${label}: ${detail}` : label, { status });
}

function invalidResponse(detail: string, cause?: unknown): PanelTransportError {
	return new PanelTransportError("invalid-response", detail, cause === undefined ? {} : { cause });
}

async function requestDirect(
	payload: unknown,
	transport: Extract<ResolvedTransport, { kind: "direct" }>,
	opts: PanelRequestOptions,
): Promise<unknown> {
	const fetchImpl = opts.fetch ?? fetch;
	const signal = opts.signal;

	let url: URL;
	try {
		url = directUrl(transport.daemonUrl);
	} catch (error) {
		throw new PanelTransportError("network", `invalid pixip daemon URL: ${errorMessage(error)}`, { cause: error });
	}

	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${transport.sessionToken}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ method: "panel", payload }),
			...(signal ? { signal } : {}),
		});
	} catch (error) {
		const result = wrapFailure(error, signal, `could not reach the pixip panel endpoint at ${url.origin}`);
		if (result === undefined) return undefined;
		return result;
	}

	let text: string;
	try {
		text = await response.text();
	} catch (error) {
		const result = wrapFailure(error, signal, "could not read the pixip panel response");
		if (result === undefined) return undefined;
		return result;
	}

	if (!response.ok) throw httpFailure(response.status, text);

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw invalidResponse(`the pixip panel endpoint returned malformed JSON (${errorMessage(error)})`, error);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw invalidResponse("the pixip panel endpoint returned an invalid response envelope");
	}
	const record = parsed as Record<string, unknown>;
	if (record["cancelled"] === true) return undefined;
	if (Object.prototype.hasOwnProperty.call(record, "value")) return record["value"];
	throw invalidResponse("the pixip panel endpoint response had neither value nor cancelled");
}

async function requestLegacy(
	payload: unknown,
	transport: Extract<ResolvedTransport, { kind: "legacy" }>,
	signal: AbortSignal | undefined,
): Promise<unknown> {
	try {
		return await transport.panel.call(transport.ui, payload, signal ? { signal } : {});
	} catch (error) {
		const result = wrapFailure(error, signal, "panel request failed");
		if (result === undefined) return undefined;
		return result;
	}
}

async function requestChannel(
	payload: unknown,
	channel: PanelChannel,
	signal: AbortSignal | undefined,
): Promise<unknown> {
	try {
		return await channel.request(payload, signal ? { signal } : {});
	} catch (error) {
		const result = wrapFailure(error, signal, "panel channel failed");
		if (result === undefined) return undefined;
		return result;
	}
}

/**
 * Request one blocking panel through the selected transport. Returns the raw
 * response value or `undefined` when cancelled. Throws `PanelUnavailableError`
 * when no transport exists and `PanelTransportError` when the selected
 * transport fails; it never falls back after a transport failure.
 */
export async function requestPanel(
	ctx: PanelContext | undefined,
	payload: unknown,
	opts: PanelRequestOptions = {},
): Promise<unknown> {
	const transport = resolveTransport(ctx, opts);
	if (!transport) throw new PanelUnavailableError();
	if (transport.kind === "channel") return requestChannel(payload, transport.channel, opts.signal);
	if (transport.kind === "direct") return requestDirect(payload, transport, opts);
	return requestLegacy(payload, transport, opts.signal);
}

// ---------------------------------------------------------------------------
// Non-blocking display surfaces. These use the direct pixip endpoint (or an
// injected channel) and return once the hub accepts the surface; there is no
// blocking response and no legacy `ctx.ui.panel` fallback.

export type SurfaceOperation = "show" | "update" | "delete";

export interface SurfaceChannelOptions {
	signal?: AbortSignal;
}

/** Injected transport for tests or alternate hosts. */
export interface SurfaceChannel {
	request(operation: SurfaceOperation, surfaceId: string, payload: unknown, opts: SurfaceChannelOptions): Promise<void>;
}

export interface SurfaceRequestOptions {
	channel?: SurfaceChannel;
	env?: PanelEnv;
	fetch?: typeof fetch;
	daemonUrl?: string;
	sessionToken?: string;
	signal?: AbortSignal;
}

type ResolvedSurfaceTransport =
	{ kind: "channel"; channel: SurfaceChannel } | { kind: "direct"; daemonUrl: string; sessionToken: string };

function resolveSurfaceTransport(opts: SurfaceRequestOptions): ResolvedSurfaceTransport | undefined {
	if (opts.channel && typeof opts.channel.request === "function") {
		return { kind: "channel", channel: opts.channel };
	}
	const env = opts.env ?? process.env;
	const daemonUrl = optionOrEnv(opts.daemonUrl, env["PIXIP_DAEMON_URL"]);
	const sessionToken = optionOrEnv(opts.sessionToken, env["PIXIP_SESSION_TOKEN"]);
	if (daemonUrl && sessionToken) return { kind: "direct", daemonUrl, sessionToken };
	return undefined;
}

/** True when showSurface/updateSurface/deleteSurface can resolve a transport. */
export function hasSurfaceTransport(opts: SurfaceRequestOptions = {}): boolean {
	return resolveSurfaceTransport(opts) !== undefined;
}

function surfaceFailure(error: unknown, signal: AbortSignal | undefined, context: string): never {
	if (cancelled(signal, error) || isAbortError(error)) {
		throw new PanelTransportError("aborted", `${context}: request was aborted`, { cause: error });
	}
	if (error instanceof PanelTransportError || error instanceof PanelUnavailableError) throw error;
	throw new PanelTransportError("network", `${context}: ${errorMessage(error)}`, { cause: error });
}

async function requestSurfaceDirect(
	operation: SurfaceOperation,
	surfaceId: string,
	payload: unknown,
	transport: Extract<ResolvedSurfaceTransport, { kind: "direct" }>,
	opts: SurfaceRequestOptions,
): Promise<void> {
	const fetchImpl = opts.fetch ?? fetch;
	let url: URL;
	try {
		url = directUrl(transport.daemonUrl);
	} catch (error) {
		throw new PanelTransportError("network", `invalid pixip daemon URL: ${errorMessage(error)}`, { cause: error });
	}
	const body =
		operation === "delete"
			? { method: `surface.${operation}`, surfaceId }
			: { method: `surface.${operation}`, surfaceId, payload };
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${transport.sessionToken}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
			...(opts.signal ? { signal: opts.signal } : {}),
		});
	} catch (error) {
		surfaceFailure(error, opts.signal, `could not reach the pixip surface endpoint at ${url.origin}`);
	}
	let text: string;
	try {
		text = await response.text();
	} catch (error) {
		surfaceFailure(error, opts.signal, "could not read the pixip surface response");
	}
	if (!response.ok) throw httpFailure(response.status, text);
}

async function requestSurfaceChannel(
	channel: SurfaceChannel,
	operation: SurfaceOperation,
	surfaceId: string,
	payload: unknown,
	opts: SurfaceRequestOptions,
): Promise<void> {
	try {
		await channel.request(operation, surfaceId, payload, opts.signal ? { signal: opts.signal } : {});
	} catch (error) {
		surfaceFailure(error, opts.signal, `surface channel ${operation} failed`);
	}
}

async function requestSurface(
	operation: SurfaceOperation,
	surfaceId: string,
	payload: unknown,
	opts: SurfaceRequestOptions = {},
): Promise<void> {
	const transport = resolveSurfaceTransport(opts);
	if (!transport) throw new PanelUnavailableError("No surface transport is available in this host.");
	if (transport.kind === "channel") {
		return await requestSurfaceChannel(transport.channel, operation, surfaceId, payload, opts);
	}
	return await requestSurfaceDirect(operation, surfaceId, payload, transport, opts);
}

/** Show or replace a non-blocking display surface by `surfaceId`. */
export async function showSurface(
	surfaceId: string,
	payload: unknown,
	opts: SurfaceRequestOptions = {},
): Promise<void> {
	await requestSurface("show", surfaceId, payload, opts);
}

/** Replace an existing non-blocking display surface by `surfaceId`. */
export async function updateSurface(
	surfaceId: string,
	payload: unknown,
	opts: SurfaceRequestOptions = {},
): Promise<void> {
	await requestSurface("update", surfaceId, payload, opts);
}

/** Delete a non-blocking display surface by `surfaceId` (missing is idempotent). */
export async function deleteSurface(surfaceId: string, opts: SurfaceRequestOptions = {}): Promise<void> {
	await requestSurface("delete", surfaceId, undefined, opts);
}
