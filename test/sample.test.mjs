import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OfflineAudioContext } from "node-web-audio-api";
import { BlipEngine } from "../lib/engine.js";
import { SR } from "./audio-helpers.mjs";

test("the bundled turnend sample decodes and plays in place of the synthesized voice", async () => {
	const bytes = readFileSync(new URL("../assets/mixkit-kids-cartoon-close-bells-2256.wav", import.meta.url));
	const ctx = new OfflineAudioContext(1, SR * 3, SR);
	const engine = new BlipEngine(ctx, { mode: "discrete", master: 1 });
	const buffer = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
	assert.ok(buffer.duration > 1, `expected a multi-second bell, got ${buffer.duration}s`);

	engine.setSample("turnend", buffer);
	const fired = [];
	engine.onEvent = (event) => fired.push(event.kind);
	engine.note("turnend", 1, 0.1);

	const data = (await ctx.startRendering()).getChannelData(0);
	assert.deepEqual(fired, ["turnend"]);
	let peak = 0;
	for (let i = Math.round(0.1 * SR); i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
	assert.ok(peak > 0.05, `sample should be audible, peak was ${peak}`);
});
