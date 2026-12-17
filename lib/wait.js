/**
 * Decides which kind of dead air the agent is in, and owns the 1 Hz pulse.
 *
 * Ported from pi-blips (https://github.com/elecnix/pi-blips), MIT License,
 * Copyright (c) 2026 Nicolas Marchildon.
 *
 * Pure by construction: it holds no audio, and its clock is injectable, so the
 * pulse schedule is testable without an output device or real time.
 */

const defaultSetTimer = (fn, ms) => setTimeout(fn, ms);
const defaultClearTimer = (handle) => clearTimeout(handle);

export function createWaitTracker(sink, enabled, options = {}) {
	const intervalMs = options.intervalMs ?? 1000;
	const setTimer = options.setTimer ?? defaultSetTimer;
	const clearTimer = options.clearTimer ?? defaultClearTimer;

	/** Tool calls still running. Tools run in parallel, so this is a set. */
	const running = new Set();
	let state = null;
	let timer;

	function disarm() {
		if (timer === undefined) return;
		clearTimer(timer);
		timer = undefined;
	}

	function arm() {
		disarm();
		timer = setTimer(() => {
			sink.beat();
			arm();
		}, intervalMs);
	}

	function begin(kind) {
		if (!enabled() || state === kind) return;
		state = kind;
		sink.begin(kind);
		arm();
	}

	function end() {
		if (state === null) return;
		state = null;
		running.clear();
		disarm();
		sink.end();
	}

	const backTo = () => (running.size > 0 ? "tool" : "model");

	return {
		state: () => state,
		agentStart: () => begin("model"),
		turnStart: () => begin("model"),
		delta: () => end(),
		toolStart: (toolCallId) => {
			running.add(toolCallId);
			begin("tool");
		},
		toolEnd: (toolCallId) => {
			running.delete(toolCallId);
			// Only ever continue a wait that is already running.
			if (state !== null) begin(backTo());
		},
		turnEnd: () => {
			if (state !== null) begin(backTo());
		},
		agentEnd: () => end(),
		stop: () => end(),
	};
}
