import test from "node:test";
import assert from "node:assert/strict";
import { Config, name, inject, apply } from "../lib/index.js";

test("plugin metadata and Config defaults match the documented shape", () => {
	assert.equal(name, "dsh-blips");
	assert.deepEqual(inject, ["commands"]);
	const defaults = Config({});
	assert.deepEqual(defaults, { enabled: true, mode: "discrete", master: 1, waitBeats: true });
	assert.equal(Config({ mode: "density", master: 2 }).mode, "density");
	assert.throws(() => Config({ mode: "nope" }));
	assert.throws(() => Config({ master: 9 }));
});

test("apply waits for the Web host and registers everything inside that scope", () => {
	const registrations = [];
	const ctx = {
		inject(services, callback) {
			registrations.push(services);
			// Simulate a Web host service.
			const child = {
				effect(fn) {
					const dispose = fn();
					if (typeof dispose === "function") dispose();
				},
				on() {},
				commands: {
					register(definition) {
						registrations.push(definition);
						return () => {};
					},
				},
			};
			callback(child);
		},
	};
	assert.doesNotThrow(() => apply(ctx, { enabled: false }));
	assert.deepEqual(registrations[0], ["webServer"]);
	assert.equal(registrations[1].name, "blips");
	// DSH only routes `/blips <args>` through the command registry when the
	// definition advertises input; without this it is sent to the model.
	assert.ok(registrations[1].input?.hint);
});
