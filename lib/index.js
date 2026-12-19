/**
 * dsh-blips — token-stream sonification for DeepSeek Harness.
 *
 * A port of pi-blips (https://github.com/elecnix/pi-blips), MIT License,
 * Copyright (c) 2026 Nicolas Marchildon.
 *
 * A blip per streamed delta, with a distinct timbre per channel: output text,
 * reasoning, tool-call arguments, tool call/result, completion, error, plus a
 * 1 Hz heartbeat for dead air while waiting on the model or on a tool.
 *
 * Host-side audio only: `node-web-audio-api` runs in a worker thread, so a
 * wedged audio device can never stall the agent loop or the Web host. Only
 * main sessions sound; subagent sessions stay silent. The plugin activates
 * only when the Web host is present, so headless profiles stay silent too.
 *
 * Every event handler here is synchronous: the audio itself lives in the
 * worker (see host.js and worker.js).
 */
import z from "@deepseek-ai/schemastery";
import { Worker } from "node:worker_threads";
import { BlipHost } from "./host.js";
import { createHostSupervisor } from "./supervisor.js";
import { createWaitTracker } from "./wait.js";
import { createBlipBridge } from "./bridge.js";

/** Diagnostic name of this plugin. */
export const name = "dsh-blips";

export const Config = z.object({
	/** Master switch. */
	enabled: z.boolean().default(true),
	/** `discrete`: one blip per delta with a per-voice floor; `density`: an 80 ms aggregated clock. */
	mode: z.union(["discrete", "density"]).default("discrete"),
	/** Master gain, 0–4. */
	master: z.number().min(0).max(4).default(1),
	/** Beat once a second while waiting on the provider or on a tool. */
	waitBeats: z.boolean().default(true),
});

/** The human-command registry is part of `dsh-base`; `/blips` is registered there. */
export const inject = ["commands"];

function warn(message) {
	process.stderr.write(`[blips] ${message}\n`);
}

/**
 * @param {import("@deepseek-ai/cordis").Context} ctx
 * @param {{ enabled?: boolean, mode?: "discrete" | "density", master?: number, waitBeats?: boolean }} config
 */
export function apply(ctx, config = {}) {
	const state = {
		enabled: config.enabled !== false,
		mode: config.mode === "density" ? "density" : "discrete",
		master: Number.isFinite(config.master) ? Math.max(0, Math.min(4, config.master)) : 1,
		waitBeats: config.waitBeats !== false,
	};

	// Web/Desktop hosts carry `webServer`; a headless profile does not, so the
	// plugin stays dormant there instead of making noise in one-shot runs.
	ctx.inject(["webServer"], (child) => {
		const supervisor = createHostSupervisor({
			enabled: () => state.enabled,
			warn,
			createHost: ({ onFatal }) =>
				new BlipHost({
					createWorker: () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" }),
					mode: state.mode,
					master: state.master,
					log: process.env.DSH_BLIPS_LOG,
					onFatal,
				}),
		});

		const waiter = createWaitTracker(
			{
				begin: (kind) => supervisor.withHost((h) => h.wait(kind)),
				beat: () => supervisor.withHost((h) => h.beat()),
				end: () => supervisor.current()?.wait(null),
			},
			() => state.waitBeats && state.enabled,
			{ intervalMs: 1000 },
		);
		const bridge = createBlipBridge({
			note: (voice) => {
				if (state.enabled) supervisor.withHost((h) => h.note(voice));
			},
			waiter,
		});

		child.effect(() => {
			supervisor.ensure();
			return () => {
				bridge.stop();
				supervisor.dispose();
			};
		});

		child.on("agent/status", (payload) => bridge.onAgentStatus(payload));
		child.on("agent/assistant-stream", (payload) => bridge.onAssistantStream(payload));
		child.on("session/event", (session, event) => bridge.onSessionEvent(session, event));
		child.on("agent/error", (payload) => bridge.onAgentError(payload));
		child.on("agent/disposed", (payload) => bridge.onAgentDisposed(payload));

		const handleCommand = (invocation) => {
			const [sub, value] = invocation.rawInput.trim().toLowerCase().split(/\s+/);
			switch (sub) {
				case "on":
					state.enabled = true;
					supervisor.ensure({ force: true });
					return { kind: "success", text: "blips: on (runtime; edit profile cordis.patch.yml to persist)" };
				case "off":
					state.enabled = false;
					bridge.stop();
					supervisor.stop();
					return { kind: "success", text: "blips: off (runtime; edit profile cordis.patch.yml to persist)" };
				case "mode":
					if (value !== "discrete" && value !== "density") {
						return { kind: "error", text: "usage: /blips mode <discrete|density>" };
					}
					state.mode = value;
					supervisor.current()?.setMode(value);
					return { kind: "success", text: `blips: mode=${value} (runtime)` };
				case "volume": {
					const level = Number(value);
					if (!Number.isFinite(level)) {
						return { kind: "error", text: "usage: /blips volume <0-4>" };
					}
					state.master = Math.max(0, Math.min(4, level));
					supervisor.current()?.setMaster(state.master);
					return { kind: "success", text: `blips: volume=${state.master} (runtime)` };
				}
				case "wait":
					if (value !== "on" && value !== "off") {
						return { kind: "error", text: "usage: /blips wait <on|off>" };
					}
					state.waitBeats = value === "on";
					if (!state.waitBeats) waiter.stop();
					return { kind: "success", text: `blips: wait=${value} (runtime)` };
				case "test": {
					const live = supervisor.ensure({ force: true });
					if (!live?.alive()) {
						return { kind: "error", text: "blips: no audio device (see stderr)" };
					}
					live.test();
					return { kind: "success", text: "blips: 7 voices, then the wait heartbeat, over ~5.5s" };
				}
				default: {
					const mode = `mode=${state.mode}, volume=${state.master}`;
					const wait = state.waitBeats ? `wait=${waiter.state() ?? "idle"}` : "wait=off";
					const snapshot = supervisor.status();
					let status = "no device";
					if (!state.enabled) {
						status = "off";
					} else if (snapshot.host) {
						const restarts = snapshot.host.restartsSoFar();
						status = `worker alive (${restarts} restart${restarts === 1 ? "" : "s"}), ${mode}, ${wait}`;
					} else if (snapshot.failures > 0) {
						status = `audio recovering (${String(snapshot.lastError)}); retry in ${Math.ceil(snapshot.retryInMs / 1000)}s`;
					}
					return { kind: "success", text: `blips: ${status}` };
				}
			}
		};

		child.effect(() =>
			child.commands.register({
				name: "blips",
				description: "Token-stream audio: on|off|mode <discrete|density>|volume <0-4>|wait <on|off>|test|status",
				input: { hint: "[on|off|mode <discrete|density>|volume <0-4>|wait <on|off>|test]" },
				handler: async (invocation) => handleCommand(invocation),
			}),
		);
	});
}
