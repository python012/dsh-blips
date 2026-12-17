/**
 * Maps DeepSeek Harness agent and session events onto the blip voices and the
 * wait heartbeat.
 *
 * Pure and transport-free: every dependency is injected, so the whole mapping
 * is testable without an audio device or a live agent.
 */

/** Whether a Session is an ordinary top-level conversation (not a subagent, side or rewind session). */
export function isMainSession(session) {
	return session?.header?.origin === undefined;
}

/**
 * @param {{
 *   note: (voice: string) => void,
 *   waiter: ReturnType<typeof import("./wait.js").createWaitTracker>,
 * }} deps
 */
export function createBlipBridge({ note, waiter }) {
	/** Main-session ids whose Agent is currently running. */
	const running = new Set();
	/** Per-session facts retained between events. */
	const states = new Map();

	/** @param {import("@deepseek-ai/dsh-agent").Agent} agent */
	function mainAgent(agent) {
		return Boolean(agent?.session) && isMainSession(agent.session);
	}

	/**
	 * One main Agent's lifecycle state changed.
	 * @param {{ agent: any, status: "idle" | "running" }} payload
	 */
	function onAgentStatus({ agent, status }) {
		if (!mainAgent(agent)) return;
		const id = agent.id;
		if (status === "running") {
			running.add(id);
			states.set(id, { lastTurnKind: undefined });
			waiter.agentStart();
			return;
		}
		if (status !== "idle") return;
		const wasRunning = running.delete(id);
		const state = states.get(id);
		states.delete(id);
		if (running.size === 0) waiter.agentEnd();
		if (!wasRunning) return;
		// Only a normally finished turn earns the completion chime. Errors and
		// aborts stay silent here; errors already sounded on agent/error.
		const kind = state?.lastTurnKind;
		if (kind === "completed" || kind === "max-tokens") note("turnend");
	}

	/**
	 * Live Assistant stream frame.
	 * @param {{ agent: any, frame: any }} payload
	 */
	function onAssistantStream({ agent, frame }) {
		if (!mainAgent(agent) || frame?.type !== "chunk") return;
		const chunk = frame.chunk;
		if (!chunk) return;
		if (chunk.type === "text-delta") {
			waiter.delta();
			note("text");
		} else if (chunk.type === "reasoning-delta") {
			waiter.delta();
			note("thinking");
		} else if (chunk.type === "tool-call-delta") {
			waiter.delta();
			note("toolarg");
		}
	}

	/**
	 * Durable Session event appended to a main Session.
	 * @param {any} session
	 * @param {{ type: string, data: any }} event
	 */
	function onSessionEvent(session, event) {
		if (!isMainSession(session)) return;
		switch (event.type) {
			case "step/start":
				waiter.turnStart();
				break;
			case "tool/call":
				waiter.toolStart(event.data.callId);
				note("toolcall");
				break;
			case "tool/result": {
				waiter.toolEnd(event.data.callId);
				const isError = event.data.message?.isError === true || event.data.error !== undefined;
				note(isError ? "error" : "toolresult");
				break;
			}
			case "turn/end": {
				const state = states.get(session.id) ?? {};
				state.lastTurnKind = event.data.reason?.kind;
				states.set(session.id, state);
				waiter.turnEnd();
				break;
			}
			default:
				break;
		}
	}

	/**
	 * A step or turn errored.
	 * @param {{ agent: any }} payload
	 */
	function onAgentError({ agent }) {
		if (!mainAgent(agent)) return;
		note("error");
	}

	/**
	 * An Agent left the registry.
	 * @param {{ agent: any }} payload
	 */
	function onAgentDisposed({ agent }) {
		if (!agent) return;
		const id = agent.id;
		running.delete(id);
		states.delete(id);
		if (running.size === 0) waiter.agentEnd();
	}

	/** Force the heartbeat off, e.g. when the feature is disabled. */
	function stop() {
		running.clear();
		states.clear();
		waiter.stop();
	}

	return {
		onAgentStatus,
		onAssistantStream,
		onSessionEvent,
		onAgentError,
		onAgentDisposed,
		stop,
		state: () => ({ running: [...running], states: new Map(states) }),
	};
}
