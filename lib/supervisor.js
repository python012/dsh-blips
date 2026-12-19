/**
 * Keeps the audio host alive across device loss, sleep/wake and worker wedges.
 *
 * A failed worker is never a permanent mute: the supervisor remembers the
 * failure, waits an exponential backoff, and recreates the host on the next
 * sound event (or immediately when `/blips test` asks for a forced retry).
 */

export function createHostSupervisor({
	createHost,
	enabled,
	now = () => Date.now(),
	baseDelayMs = 5_000,
	maxDelayMs = 30_000,
	stableMs = 30_000,
	warn = () => {},
}) {
	/** @type {any} */
	let host;
	let disposed = false;
	let failures = 0;
	let lastFailureAt = 0;
	let startedAt = 0;
	let lastError;

	function retryDelay(count = failures) {
		if (count <= 0) return 0;
		return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.min(count - 1, 10));
	}

	function closeHost(target) {
		if (!target) return;
		try {
			target.close();
		} catch {
			// A dead worker must not prevent the supervisor from moving on.
		}
		if (target === host) host = undefined;
	}

	function fail(instance, error) {
		if (instance !== undefined && instance !== host) return;
		if (instance !== undefined) closeHost(instance);
		lastError = error;
		failures += 1;
		lastFailureAt = now();
		const delay = retryDelay();
		warn(`audio worker failed: ${String(error)}; will retry on next sound event after ${Math.ceil(delay / 1000)}s`);
	}

	function boot() {
		if (disposed || !enabled()) return undefined;
		let instance;
		try {
			instance = createHost({
				onFatal: (error) => fail(instance, error),
			});
			host = instance;
			startedAt = now();
			instance.start();
			return instance;
		} catch (error) {
			host = undefined;
			lastError = error;
			failures += 1;
			lastFailureAt = now();
			const delay = retryDelay();
			warn(`audio unavailable: ${String(error)}; will retry on next sound event after ${Math.ceil(delay / 1000)}s`);
			return undefined;
		}
	}

	/** Return a live host, recreating it when the backoff has elapsed. */
	function ensure({ force = false } = {}) {
		if (disposed || !enabled()) return undefined;
		if (host) {
			if (host.alive()) {
				// Only a host that stayed healthy for a while clears the backoff.
				if (failures > 0 && now() - startedAt >= stableMs) {
					failures = 0;
					lastError = undefined;
				}
				return host;
			}
			closeHost(host);
		}
		if (!force && failures > 0 && now() - lastFailureAt < retryDelay()) return undefined;
		return boot();
	}

	/** The live host without triggering a retry. */
	function current() {
		const live = host && host.alive() ? host : undefined;
		if (live && failures > 0 && now() - startedAt >= stableMs) {
			failures = 0;
			lastError = undefined;
		}
		return live;
	}

	/** Send to the audio host, booting/retrying it if needed. */
	function withHost(action, options) {
		const live = ensure(options);
		if (live && live.alive()) return action(live);
		return undefined;
	}

	/** Close the current host and forget its failure state (used by `/blips off`). */
	function stop() {
		closeHost(host);
		host = undefined;
		failures = 0;
		lastFailureAt = 0;
		lastError = undefined;
	}

	/** Plugin unload: close the host and never boot again. */
	function dispose() {
		disposed = true;
		stop();
	}

	function status() {
		const live = host && host.alive() ? host : undefined;
		const retryInMs = failures > 0 && !live ? Math.max(0, retryDelay() - (now() - lastFailureAt)) : 0;
		return { host: live, failures, retryInMs, lastError };
	}

	return { ensure, current, withHost, stop, dispose, status, retryDelay };
}
