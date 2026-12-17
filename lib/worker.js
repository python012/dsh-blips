/**
 * Audio worker entry point.
 *
 * Ported from pi-blips (https://github.com/elecnix/pi-blips), MIT License,
 * Copyright (c) 2026 Nicolas Marchildon.
 *
 * Owns the `AudioContext`, the blip engine, and the density clock, so every
 * call into `node-web-audio-api` happens off DSH's main thread.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { BlipEngine } from "./engine.js";

/** How often the density mode aggregates the stream, in milliseconds. */
const DENSITY_TICK_MS = 80;
/** Sample played for the turn-end voice instead of the synthesized chirp. */
const TURNEND_SAMPLE = new URL("../assets/mixkit-kids-cartoon-close-bells-2256.wav", import.meta.url);

/**
 * @param {{ postMessage(message: unknown): void, on(event: "message", listener: (message: any) => void): unknown }} port
 */
export function runAudioWorker(port) {
	/** @type {BlipEngine | undefined} */
	let engine;
	/** @type {import("node-web-audio-api").AudioContext | undefined} */
	let ctx;
	/** @type {ReturnType<typeof setInterval> | undefined} */
	let ticker;

	function stopTicker() {
		if (ticker) clearInterval(ticker);
		ticker = undefined;
	}

	function startTicker() {
		stopTicker();
		if (!engine || engine.mode !== "density") return;
		ticker = setInterval(() => engine?.flush(), DENSITY_TICK_MS);
	}

	async function boot(command) {
		stopTicker();
		// Lazy so a missing/broken audio backend cannot break plugin loading.
		const { AudioContext } = await import("node-web-audio-api");
		ctx = new AudioContext();
		engine = new BlipEngine(ctx, {
			mode: command.mode,
			master: command.master,
			onEvent: command.log
				? (event) => appendFileSync(command.log, `${event.kind} ${event.at.toFixed(3)} ${event.weight ?? 1}\n`)
				: undefined,
			onError: (error) => port.postMessage({ type: "dead", error: String(error) }),
		});
		try {
			const bytes = readFileSync(TURNEND_SAMPLE);
			const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
			engine.setSample("turnend", await ctx.decodeAudioData(data));
		} catch (error) {
			// Missing/broken sample: keep the synthesized turn-end voice.
			process.stderr.write(`[blips] could not load turnend sample: ${String(error)}\n`);
		}
		startTicker();
		port.postMessage({ type: "ready" });
	}

	port.on("message", (command) => {
		try {
			switch (command.type) {
				case "init":
					void boot(command).catch((error) => port.postMessage({ type: "dead", error: String(error) }));
					break;
				case "note":
					engine?.note(command.voice);
					break;
				case "wait":
					engine?.wait(command.kind);
					break;
				case "beat":
					engine?.beat();
					break;
				case "mode":
					if (engine) engine.mode = command.mode;
					startTicker();
					break;
				case "master":
					engine?.setMaster(command.master);
					break;
				case "test":
					engine?.test();
					break;
				case "ping":
					port.postMessage({ type: "pong", id: command.id });
					break;
				case "close":
					stopTicker();
					void ctx?.close();
					break;
			}
		} catch (error) {
			port.postMessage({ type: "dead", error: String(error) });
		}
	});
}

// Only wire the real parent port when actually running as a worker.
if (parentPort) runAudioWorker(parentPort);
