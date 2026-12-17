/**
 * Sonification engine for a token stream.
 *
 * Ported from pi-blips (https://github.com/elecnix/pi-blips), MIT License,
 * Copyright (c) 2026 Nicolas Marchildon.
 *
 * Works on any BaseAudioContext (live device or OfflineAudioContext), so the
 * same code paths can be rendered to a file for testing.
 *
 * Every method here is synchronous. DSH awaits stream handlers in order, so
 * nothing in this file may await or spawn a process.
 */

export const VOICES = {
	text: { wave: "sine", freq: 740, spread: 70, dur: 0.05, gain: 0.3, minGap: 0.045, density: { dur: 0.16, gain: 0.25 } },
	thinking: { wave: "triangle", freq: 300, spread: 25, dur: 0.09, gain: 0.22, minGap: 0.07, density: { dur: 0.2, gain: 0.2 } },
	toolarg: { wave: "triangle", freq: 1250, spread: 400, dur: 0.02, gain: 0.12, minGap: 0.05, density: { dur: 0.09, gain: 0.14 } },
	toolcall: { wave: "square", freq: 500, dur: 0.09, gain: 0.3, glide: 1.6 },
	toolresult: { wave: "square", freq: 900, dur: 0.09, gain: 0.28, glide: 0.5 },
	turnend: { wave: "sine", freq: 1050, dur: 0.22, gain: 0.3, glide: 0.75 },
	error: { wave: "sawtooth", freq: 170, dur: 0.28, gain: 0.45 },
	// Waiting, at one beat per second, alternating high/low. Two personalities so
	// the two kinds of dead air are distinguishable with your eyes closed: a
	// patient falling triangle while the provider thinks, a bright rising square
	// while a tool runs. The 0.5 s floor absorbs state flapping.
	waitmodel: { wave: "triangle", freq: 520, alt: 390, dur: 0.08, gain: 0.16, minGap: 0.5 },
	waittool: { wave: "square", freq: 660, alt: 990, dur: 0.045, gain: 0.15, minGap: 0.5 },
};

/** The voice each wait personality beats with. */
export const WAIT_VOICE = { model: "waitmodel", tool: "waittool" };

export class BlipEngine {
	/**
	 * @param {import("node-web-audio-api").BaseAudioContext} ctx
	 * @param {{ master?: number, mode?: "discrete" | "density", onEvent?: (event: { kind: string, at: number, weight?: number }) => void, onError?: (error: unknown) => void }} [options]
	 */
	constructor(ctx, options = {}) {
		this.ctx = ctx;
		this.mode = options.mode ?? "discrete";
		this.onEvent = options.onEvent;
		this.onError = options.onError;

		/** @type {Map<string, number>} */
		this.pending = new Map();
		/** @type {Map<string, number>} */
		this.lastFire = new Map();
		/** @type {number[]} */
		this.hits = [];
		/** @type {Record<string, number>} */
		this.fired = {};
		/** Decoded sample overrides, played instead of the synthesized voice. */
		this.samples = new Map();
		this.suppressed = 0;
		/** Set when the audio backend throws, so a lost device cannot spam errors per delta. */
		this.dead = false;
		/** Current wait state, or null when the agent is not blocked on anything. */
		this.waiting = null;
		this.beatParity = 0;

		this.out = ctx.createGain();
		this.out.gain.value = options.master ?? 1;
		// Safety net for overlapping blips at 20/s; not a mix-bus compressor.
		const limiter = ctx.createDynamicsCompressor();
		limiter.threshold.value = -10;
		limiter.ratio.value = 8;
		limiter.attack.value = 0.003;
		limiter.release.value = 0.1;
		this.out.connect(limiter).connect(ctx.destination);
	}

	setMaster(value) {
		this.out.gain.value = Math.max(0, Math.min(4, value));
	}

	/** Play a decoded audio buffer in place of the synthesized voice. */
	setSample(voice, buffer) {
		this.samples.set(voice, buffer);
	}

	/**
	 * Record one stream event. In discrete mode it sounds immediately; in density
	 * mode it accumulates weight for the next flush().
	 */
	note(voice, weight = 1, when) {
		const spec = VOICES[voice];
		if (!spec) return;
		if (this.mode === "discrete" || !spec.density) {
			this.safeFire(voice, { when });
			return;
		}
		this.pending.set(voice, (this.pending.get(voice) ?? 0) + weight);
		this.count();
	}

	/**
	 * Called on the density clock. Emits at most one aggregated blip per active
	 * streaming voice; structural voices never queue here.
	 */
	flush(when) {
		if (this.pending.size === 0) return;
		const entries = [...this.pending.entries()];
		this.pending.clear();
		const now = when ?? this.ctx.currentTime;
		for (const [voice, weight] of entries) {
			const intensity = Math.min(1, weight / 4);
			const rate = weight / 0.08;
			const detune = 1 + Math.min(1, rate / 60) * 0.6;
			this.safeFire(voice, { when: now, gain: 0.5 + intensity * 0.5, detune, density: true, weight });
		}
	}

	/**
	 * The `/blips test` sequence: one of each streaming and structural voice, then
	 * the wait heartbeat at its real 1 Hz cadence, high and low per personality.
	 */
	test(now = this.ctx.currentTime + 0.1) {
		const order = ["text", "thinking", "toolarg", "toolcall", "toolresult", "turnend", "error"];
		order.forEach((voice, i) => this.safeFire(voice, { when: now + i * 0.4, bypassGate: true }));

		let at = now + order.length * 0.4 + 0.6;
		for (const kind of ["model", "tool"]) {
			for (let parity = 0; parity < 2; parity++) {
				this.fireBeat(kind, parity, at);
				at += 1;
			}
		}
		return at - now - 1;
	}

	/** Which wait state is currently heartbeating, if any. */
	waitState() {
		return this.waiting;
	}

	/**
	 * Enter or leave a wait state: "model" while the provider is being asked,
	 * "tool" while tools run.
	 */
	wait(kind, when) {
		if (this.waiting === kind) return;
		this.waiting = kind;
		this.beatParity = 0;
		if (kind) this.fireBeat(kind, this.beatParity++, when);
	}

	/** One beat of the wait heartbeat; a no-op when nothing is pending. */
	beat(when) {
		if (!this.waiting) return;
		this.fireBeat(this.waiting, this.beatParity++, when);
	}

	/** One beat, stepping between the spec's two pitches. */
	fireBeat(kind, parity, when) {
		const voice = WAIT_VOICE[kind];
		const spec = VOICES[voice];
		this.safeFire(voice, { when, pitch: parity % 2 === 1 ? (spec.alt ?? spec.freq) : spec.freq });
	}

	/** Blips per second over the last `window` seconds. */
	rate(window = 1) {
		const cut = this.ctx.currentTime - window;
		while (this.hits.length && this.hits[0] < cut) this.hits.shift();
		return this.hits.length / window;
	}

	stats() {
		return { fired: { ...this.fired }, dropped: this.suppressed, pending: this.pending.size, dead: this.dead };
	}

	/** True once the audio backend has failed; every later note is a no-op. */
	isDead() {
		return this.dead;
	}

	count() {
		this.hits.push(this.ctx.currentTime);
	}

	safeFire(voice, opts = {}) {
		if (this.dead) return;
		try {
			this.fire(voice, opts);
		} catch (error) {
			this.dead = true;
			this.onError?.(error);
		}
	}

	fire(voice, opts = {}) {
		const spec = VOICES[voice];
		if (!spec) return;
		const now = opts.when ?? this.ctx.currentTime + 0.005;
		const gap = opts.bypassGate ? 0 : (spec.minGap ?? 0);
		const prev = this.lastFire.get(voice);
		if (gap > 0 && prev !== undefined && now - prev < gap) {
			this.suppressed++;
			return;
		}
		this.lastFire.set(voice, now);

		const shape = opts.density && spec.density ? spec.density : spec;
		const detune = opts.detune ?? 1;
		// The heartbeats step between two fixed pitches, so they skip the detune.
		const freq = opts.pitch ?? spec.freq * detune * (1 + ((Math.random() - 0.5) * (spec.spread ?? 0)) / spec.freq);

		const env = this.ctx.createGain();
		const peak = shape.gain * (opts.gain ?? 1);
		const sample = this.samples.get(voice);

		if (sample) {
			// Sample-backed voice: play the decoded file, headed and tailed with
			// short ramps so it does not click, at the same peak as the old voice.
			const end = now + sample.duration;
			const attack = Math.min(0.006, sample.duration / 4);
			const release = Math.min(0.03, sample.duration / 4);
			env.gain.setValueAtTime(0, now);
			env.gain.linearRampToValueAtTime(peak, now + attack);
			env.gain.setValueAtTime(peak, Math.max(now + attack, end - release));
			env.gain.linearRampToValueAtTime(0, end);

			const src = this.ctx.createBufferSource();
			src.buffer = sample;
			src.connect(env).connect(this.out);
			src.start(now);
			src.stop(end + 0.01);
		} else {
			const osc = this.ctx.createOscillator();
			osc.type = spec.wave;
			osc.frequency.setValueAtTime(freq, now);
			if (spec.glide) osc.frequency.exponentialRampToValueAtTime(freq * spec.glide, now + shape.dur);

			env.gain.setValueAtTime(0, now);
			env.gain.linearRampToValueAtTime(peak, now + Math.min(0.006, shape.dur / 4));
			env.gain.exponentialRampToValueAtTime(0.0001, now + shape.dur);

			osc.connect(env).connect(this.out);
			osc.start(now);
			osc.stop(now + shape.dur + 0.02);
		}
		this.fired[voice] = (this.fired[voice] ?? 0) + 1;
		this.count();
		this.onEvent?.({ kind: voice, at: now, weight: opts.weight });
	}
}
