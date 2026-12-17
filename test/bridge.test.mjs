import test from "node:test";
import assert from "node:assert/strict";
import { createBlipBridge, isMainSession } from "../lib/bridge.js";

function harness() {
	const notes = [];
	const waitCalls = [];
	const waiter = {
		agentStart: () => waitCalls.push("agentStart"),
		turnStart: () => waitCalls.push("turnStart"),
		delta: () => waitCalls.push("delta"),
		toolStart: (id) => waitCalls.push(`toolStart:${id}`),
		toolEnd: (id) => waitCalls.push(`toolEnd:${id}`),
		turnEnd: () => waitCalls.push("turnEnd"),
		agentEnd: () => waitCalls.push("agentEnd"),
		stop: () => waitCalls.push("stop"),
		state: () => null,
	};
	const bridge = createBlipBridge({ note: (voice) => notes.push(voice), waiter });
	return { bridge, notes, waitCalls };
}

const mainSession = (id = "s1") => ({ id, header: { origin: undefined } });
const subagentSession = (id = "sub1") => ({ id, header: { origin: "subagent" } });
const mainAgent = (session = mainSession()) => ({ id: session.id, session });
const subagentAgent = (session = subagentSession()) => ({ id: session.id, session });

test("subagent, side and rewind sessions are recognised as non-main", () => {
	assert.equal(isMainSession(mainSession()), true);
	assert.equal(isMainSession(subagentSession()), false);
	assert.equal(isMainSession({ id: "side1", header: { origin: "side" } }), false);
	assert.equal(isMainSession({ id: "r1", header: { origin: "rewind" } }), false);
});

test("subagent streaming, tools, errors and completion stay silent", () => {
	const { bridge, notes, waitCalls } = harness();
	const agent = subagentAgent();
	const session = agent.session;

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onAssistantStream({ agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "hi" } } });
	bridge.onSessionEvent(session, { type: "step/start", data: {} });
	bridge.onSessionEvent(session, { type: "tool/call", data: { callId: "c1" } });
	bridge.onSessionEvent(session, { type: "tool/result", data: { callId: "c1", message: { isError: false } } });
	bridge.onAgentError({ agent });
	bridge.onSessionEvent(session, { type: "turn/end", data: { reason: { kind: "completed" } } });
	bridge.onAgentStatus({ agent, status: "idle" });

	assert.deepEqual(notes, []);
	assert.deepEqual(waitCalls, []);
});

test("stream deltas map to distinct voices and end the wait heartbeat", () => {
	const { bridge, notes, waitCalls } = harness();
	const agent = mainAgent();

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onAssistantStream({ agent, frame: { type: "start" } });
	bridge.onAssistantStream({ agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "a" } } });
	bridge.onAssistantStream({ agent, frame: { type: "chunk", chunk: { type: "reasoning-delta", text: "b" } } });
	bridge.onAssistantStream({ agent, frame: { type: "chunk", chunk: { type: "tool-call-delta", argumentsDelta: "{" } } });
	bridge.onAssistantStream({ agent, frame: { type: "chunk", chunk: { type: "usage" } } });
	bridge.onAgentStatus({ agent, status: "idle" });

	assert.deepEqual(notes, ["text", "thinking", "toolarg"]);
	assert.deepEqual(waitCalls, ["agentStart", "delta", "delta", "delta", "agentEnd"]);
});

test("tool and step events drive the heartbeat", () => {
	const { bridge, notes, waitCalls } = harness();
	const session = mainSession();
	const agent = mainAgent(session);

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onSessionEvent(session, { type: "step/start", data: {} });
	bridge.onSessionEvent(session, { type: "tool/call", data: { callId: "c1" } });
	bridge.onSessionEvent(session, { type: "tool/result", data: { callId: "c1", message: { isError: false } } });

	assert.deepEqual(notes, ["toolcall", "toolresult"]);
	assert.deepEqual(waitCalls, ["agentStart", "turnStart", "toolStart:c1", "toolEnd:c1"]);
});

test("a failed tool sounds the error voice", () => {
	const { bridge, notes } = harness();
	const session = mainSession();
	bridge.onSessionEvent(session, {
		type: "tool/result",
		data: { callId: "c1", message: { isError: true }, error: { name: "ToolError", code: "X" } },
	});
	assert.deepEqual(notes, ["error"]);
});

test("turnend only fires when the main agent runs to idle after a completed turn", () => {
	const { bridge, notes, waitCalls } = harness();
	const session = mainSession();
	const agent = mainAgent(session);

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onSessionEvent(session, { type: "turn/end", data: { reason: { kind: "completed" } } });
	bridge.onAgentStatus({ agent, status: "idle" });

	assert.deepEqual(notes, ["turnend"]);
	assert.deepEqual(waitCalls, ["agentStart", "turnEnd", "agentEnd"]);
});

test("aborted turns stay silent, errors sound once on agent/error", () => {
	const { bridge, notes } = harness();
	const session = mainSession();
	const agent = mainAgent(session);

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onSessionEvent(session, { type: "turn/end", data: { reason: { kind: "aborted" } } });
	bridge.onAgentStatus({ agent, status: "idle" });
	assert.deepEqual(notes, []);

	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onAgentError({ agent });
	bridge.onSessionEvent(session, { type: "turn/end", data: { reason: { kind: "error" } } });
	bridge.onAgentStatus({ agent, status: "idle" });
	assert.deepEqual(notes, ["error"]);
});

test("only the last running main agent ends the global heartbeat", () => {
	const { bridge, notes, waitCalls } = harness();
	const a = mainAgent(mainSession("s1"));
	const b = mainAgent(mainSession("s2"));

	bridge.onAgentStatus({ agent: a, status: "running" });
	bridge.onAgentStatus({ agent: b, status: "running" });
	bridge.onAgentStatus({ agent: a, status: "idle" });
	assert.ok(!waitCalls.includes("agentEnd"));
	bridge.onAgentStatus({ agent: b, status: "idle" });
	assert.equal(waitCalls.filter((call) => call === "agentEnd").length, 1);
	assert.equal(notes.length, 0, "no turn/end was recorded for either session");
});

test("disposing an agent clears its running state and stops the heartbeat", () => {
	const { bridge, waitCalls } = harness();
	const agent = mainAgent();
	bridge.onAgentStatus({ agent, status: "running" });
	bridge.onAgentDisposed({ agent });
	assert.ok(waitCalls.includes("agentEnd"));
});
