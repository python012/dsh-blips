/**
 * Owns the audio worker so no audio call ever runs on DSH's main thread.
 *
 * Ported from pi-blips (https://github.com/elecnix/pi-blips), MIT License,
 * Copyright (c) 2026 Nicolas Marchildon.
 *
 * `node-web-audio-api` enqueues every graph mutation onto a bounded 256-slot
 * channel whose only drainer is the audio device callback. When the device
 * stops calling back, the queue fills and the next blip blocks its caller
 * inside `send()` with no deadline. Running the context and engine in a worker
 * means the worker may wedge while the DSH host stays responsive.
 *
 * A watchdog probes the worker. A worker stuck in a native call stops running
 * its event loop, so it stops answering pings; the host then terminates it and
 * starts a fresh one.
 */

export class BlipHost {
	/**
	 * @param {{
	 *   createWorker: () => { postMessage(message: unknown): void, terminate(): unknown, on(event: "message", listener: (message: unknown) => void): unknown, unref?(): void },
	 *   mode: "discrete" | "density",
	 *   master: number,
	 *   pingIntervalMs?: number,
	 *   pongTimeoutMs?: number,
	 *   maxRestarts?: number,
	 *   onFatal?: (error: unknown) => void,
	 *   setTimer?: (fn: () => void, ms: number) => unknown,
	 *   clearTimer?: (handle: unknown) => void,
	 *   now?: () => number,
	 *   log?: string,
	 * }} options
	 */
	constructor(options) {
		this.createWorker = options.createWorker;
		this.onFatal = options.onFatal;
		this.setTimer = options.setTimer ?? ((fn, ms) => setInterval(fn, ms));
		this.clearTimer = options.clearTimer ?? ((handle) => clearInterval(handle));
		this.now = options.now ?? (() => Date.now());
		this.pingIntervalMs = options.pingIntervalMs ?? 5_000;
		this.pongTimeoutMs = options.pongTimeoutMs ?? 15_000;
		this.maxRestarts = options.maxRestarts ?? 5;
		this.mode = options.mode;
		this.master = options.master;
		this.log = options.log;

		this.worker = undefined;
		this.timer = undefined;
		this.pingId = 0;
		this.lastPongAt = 0;
		this.restarts = 0;
		this.stopped = false;
		this.fatal = false;
		this.ready = false;
		/** Commands posted before the worker finishes async boot, flushed on ready. */
		this.queue = [];
	}

	start() {
		if (this.stopped || this.worker) return;
		this.spawn();
	}

	/** True while audio is expected to work. */
	alive() {
		return !this.stopped && !this.fatal && this.worker !== undefined;
	}

	/** How many times a wedged worker has been replaced (for `/blips status`). */
	restartsSoFar() {
		return this.restarts;
	}

	note(voice) {
		this.send({ type: "note", voice });
	}

	wait(kind) {
		this.send({ type: "wait", kind });
	}

	beat() {
		this.send({ type: "beat" });
	}

	setMode(mode) {
		this.mode = mode;
		this.send({ type: "mode", mode });
	}

	setMaster(master) {
		this.master = master;
		this.send({ type: "master", master });
	}

	test() {
		this.send({ type: "test" });
	}

	close() {
		this.stopped = true;
		this.stopTimer();
		this.queue = [];
		const doomed = this.worker;
		this.worker = undefined;
		if (doomed) void Promise.resolve(doomed.terminate()).catch(() => {});
	}

	spawn() {
		const worker = this.createWorker();
		this.worker = worker;
		this.ready = false;
		this.queue = [];
		this.lastPongAt = this.now();
		worker.on("message", (message) => this.onMessage(message));
		worker.unref?.();
		worker.postMessage({
			type: "init",
			mode: this.mode,
			master: this.master,
			...(this.log !== undefined ? { log: this.log } : {}),
		});
		this.timer = this.setTimer(() => this.probe(), this.pingIntervalMs);
	}

	probe() {
		if (this.stopped || !this.worker) return;
		this.worker.postMessage({ type: "ping", id: ++this.pingId });
		if (this.now() - this.lastPongAt > this.pongTimeoutMs) {
			this.replace();
		}
	}

	onMessage(message) {
		const typed = message ?? {};
		if (typed.type === "pong") {
			this.lastPongAt = this.now();
			return;
		}
		if (typed.type === "ready") {
			this.lastPongAt = this.now();
			this.ready = true;
			const queued = this.queue;
			this.queue = [];
			for (const pending of queued) this.worker?.postMessage(pending);
			return;
		}
		if (typed.type === "dead") {
			this.stopTimer();
			this.fatal = true;
			this.onFatal?.(new Error(typed.error ?? "audio worker reported a dead device"));
		}
	}

	/** Terminate a wedged worker and start a fresh context, up to the restart cap. */
	replace() {
		const doomed = this.worker;
		this.worker = undefined;
		if (doomed) void Promise.resolve(doomed.terminate()).catch(() => {});
		if (this.stopped) return;

		this.restarts += 1;
		if (this.restarts > this.maxRestarts) {
			this.stopTimer();
			this.fatal = true;
			this.onFatal?.(new Error(`audio disabled after ${this.maxRestarts} wedged workers`));
			return;
		}
		this.spawn();
	}

	/**
	 * Send to the ready worker, queue while it boots, and drop while it is wedged
	 * so its inbox cannot grow unbounded.
	 */
	send(message) {
		if (!this.alive()) return;
		if (this.now() - this.lastPongAt > this.pongTimeoutMs) return;
		if (!this.ready) {
			this.queue.push(message);
			// Keep a wedged boot from accumulating stream notes forever.
			if (this.queue.length > 64) this.queue.shift();
			return;
		}
		this.worker.postMessage(message);
	}

	stopTimer() {
		if (this.timer === undefined) return;
		this.clearTimer(this.timer);
		this.timer = undefined;
	}
}
