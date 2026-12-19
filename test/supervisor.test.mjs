import test from "node:test";
import assert from "node:assert/strict";
import { createHostSupervisor } from "../lib/supervisor.js";

class FakeHost {
	constructor(hooks) {
		this.hooks = hooks;
		this.started = false;
		this.closed = false;
		this.live = true;
		this.restarts = 0;
		this.sent = [];
	}
	start() {
		this.started = true;
	}
	alive() {
		return this.live && !this.closed;
	}
	close() {
		this.closed = true;
	}
	restartsSoFar() {
		return this.restarts;
	}
	note(voice) {
		this.sent.push(["note", voice]);
	}
	wait(kind) {
		this.sent.push(["wait", kind]);
	}
	beat() {
		this.sent.push(["beat"]);
	}
	setMode(mode) {
		this.sent.push(["mode", mode]);
	}
	setMaster(master) {
		this.sent.push(["master", master]);
	}
	test() {
		this.sent.push(["test"]);
	}
	fail(error = new Error("device gone")) {
		this.live = false;
		this.hooks.onFatal(error);
	}
}

function harness(overrides = {}) {
	let now = 1000;
	const hosts = [];
	const warnings = [];
	const supervisor = createHostSupervisor({
		createHost: (hooks) => {
			const host = new FakeHost(hooks);
			hosts.push(host);
			return host;
		},
		enabled: () => true,
		now: () => now,
		warn: (message) => warnings.push(message),
		...overrides,
	});
	return {
		supervisor,
		hosts,
		warnings,
		current: () => hosts.at(-1),
		advance: (ms) => {
			now += ms;
		},
	};
}

test("a dead worker is closed and recreated on the next sound event after the cooldown", () => {
	const { supervisor, hosts, warnings, advance } = harness();
	assert.equal(supervisor.ensure(), hosts[0]);
	assert.equal(hosts[0].started, true);

	supervisor.withHost((host) => host.note("text"));
	assert.deepEqual(hosts[0].sent, [["note", "text"]]);

	hosts[0].fail(new Error("device gone"));
	assert.equal(hosts[0].closed, true);
	assert.equal(supervisor.ensure(), undefined, "no immediate respawn");
	assert.equal(hosts.length, 1);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /device gone.*retry/i);

	// Cooldown not over yet.
	advance(4999);
	assert.equal(supervisor.withHost((host) => host.note("text")), undefined);
	assert.equal(hosts.length, 1);

	advance(1);
	assert.equal(supervisor.withHost((host) => host.note("text")), undefined);
	assert.equal(hosts.length, 2, "a fresh worker is spawned after the cooldown");
	assert.equal(hosts[1].started, true);
	assert.deepEqual(hosts[1].sent, [["note", "text"]]);
});

test("repeated quick failures back off exponentially, and a stable host resets it", () => {
	const { supervisor, hosts, advance } = harness();
	supervisor.ensure();
	hosts[0].fail();
	advance(5000);
	supervisor.ensure();
	assert.equal(hosts.length, 2);

	// The second worker dies almost immediately: the next wait is 10 seconds.
	hosts[1].fail();
	advance(9999);
	assert.equal(supervisor.ensure(), undefined);
	assert.equal(hosts.length, 2);
	advance(1);
	assert.equal(supervisor.ensure(), hosts[2]);

	// Staying healthy for 30 seconds resets the backoff.
	advance(30_000);
	assert.equal(supervisor.ensure(), hosts[2]);
	hosts[2].fail();
	advance(5000);
	assert.equal(supervisor.ensure(), hosts[3], "backoff is back to the base delay");
});

test("force bypasses the cooldown for an explicit /blips test or on", () => {
	const { supervisor, hosts } = harness();
	supervisor.ensure();
	hosts[0].fail();
	assert.equal(supervisor.ensure(), undefined);
	assert.equal(supervisor.ensure({ force: true }), hosts[1]);
	assert.equal(hosts.length, 2);
});

test("a construction failure is retried after the cooldown", () => {
	let attempts = 0;
	const hosts = [];
	const warnings = [];
	let now = 0;
	const supervisor = createHostSupervisor({
		createHost: (hooks) => {
			attempts += 1;
			if (attempts === 1) throw new Error("no audio device");
			const host = new FakeHost(hooks);
			hosts.push(host);
			return host;
		},
		enabled: () => true,
		now: () => now,
		warn: (message) => warnings.push(message),
	});

	assert.equal(supervisor.ensure(), undefined);
	assert.equal(supervisor.status().failures, 1);
	assert.match(warnings[0], /no audio device/);

	now += 5000;
	assert.equal(supervisor.ensure(), hosts[0]);
	assert.equal(attempts, 2);
});

test("current() never boots a host, and stop/dispose are respected", () => {
	const { supervisor, hosts } = harness();
	hosts.length = 0;
	assert.equal(supervisor.current(), undefined);
	assert.equal(hosts.length, 0);

	hosts.length = 0;
	assert.equal(supervisor.ensure(), hosts[0]);
	supervisor.stop();
	assert.equal(hosts[0].closed, true);
	assert.equal(supervisor.current(), undefined);
	assert.equal(supervisor.status().failures, 0);

	assert.equal(supervisor.ensure(), hosts[1]);
	supervisor.dispose();
	assert.equal(hosts[1].closed, true);
	assert.equal(supervisor.ensure(), undefined);
	assert.equal(supervisor.ensure({ force: true }), undefined);
	assert.equal(hosts.length, 2);
});

test("status reports the remaining retry delay", () => {
	let now = 0;
	const hosts = [];
	const supervisor = createHostSupervisor({
		createHost: (hooks) => {
			const host = new FakeHost(hooks);
			hosts.push(host);
			return host;
		},
		enabled: () => true,
		now: () => now,
	});
	supervisor.ensure();
	hosts[0].fail();
	now += 2000;
	const snapshot = supervisor.status();
	assert.equal(snapshot.failures, 1);
	assert.equal(snapshot.retryInMs, 3000);
	assert.equal(snapshot.host, undefined);
	assert.match(String(snapshot.lastError), /device gone/);
});
