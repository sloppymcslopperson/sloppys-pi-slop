/**
 * Pixip adapter for the generic FIT panel transport.
 *
 * This is the only FIT module that knows how a panel host is discovered. It
 * wraps the vendored shared `pixip-panel` client so command code and the A2UI
 * surface builder can stay independent of pixip-specific env vars and HTTP.
 */

import type { A2uiPanelOptions, A2uiPanelTransport } from "./a2ui.ts";
import {
	hasPanelTransport,
	requestPanel,
	type PanelChannel,
	type PanelContext,
	type PanelRequestOptions,
} from "./vendor/pixip-panel.ts";

export interface FitPanelOptions {
	channel?: PanelChannel;
	env?: Record<string, string | undefined>;
	fetch?: typeof fetch;
	daemonUrl?: string;
	sessionToken?: string;
}

export type FitPanelTransport = A2uiPanelTransport;

/**
 * Resolve the shared panel client's current transport. Returns undefined when
 * no injected channel, direct pixip env pair, or legacy `ctx.ui.panel` exists.
 */
export function resolvePanelTransport(
	ctx: unknown,
	options: FitPanelOptions = {},
): FitPanelTransport | undefined {
	const panelCtx = (ctx && typeof ctx === "object" ? ctx : {}) as PanelContext;
	const requestOptions: PanelRequestOptions = {
		...(options.channel ? { channel: options.channel } : {}),
		...(options.env ? { env: options.env } : {}),
		...(options.fetch ? { fetch: options.fetch } : {}),
		...(options.daemonUrl !== undefined ? { daemonUrl: options.daemonUrl } : {}),
		...(options.sessionToken !== undefined
			? { sessionToken: options.sessionToken }
			: {}),
	};
	if (!hasPanelTransport(panelCtx, requestOptions)) return undefined;
	return {
		request(payload, opts: A2uiPanelOptions = {}) {
			return requestPanel(panelCtx, payload, {
				...requestOptions,
				...(opts.signal ? { signal: opts.signal } : {}),
			});
		},
	};
}
