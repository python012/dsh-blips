# dsh-blips

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

English | [中文](README.zh.md)

**Hear your DeepSeek Harness agent think and act.**

A DeepSeek Harness (DSH) plugin that plays a short blip for every token the
model streams, with a different timbre per channel: output text, reasoning,
tool-call arguments, tool call, tool result, completion and error. You can hear
when the model stops reasoning and starts writing code, hear a tool call land,
and hear a task finish without looking at the screen.

`dsh-blips` is a port of [`pi-blips`](https://github.com/elecnix/pi-blips) by
Nicolas Marchildon. The completion voice uses a real bell sample instead of the
synthesized chirp. See [ATTRIBUTION.md](ATTRIBUTION.md).

```
            |    |    |    |    |    |    |
text        ▓
thinking      ▓
toolarg         ▓
toolcall          ▓
toolresult          ▓
turnend               ▓
error                   ▓
waitmodel                    ▓    ▓
waittool                               ▓    ▓
```

## Requirements

- DeepSeek Harness `>=0.2.0 <0.4.0` (verified against `0.2.2-rc.5` and `0.3.0-rc.3`)
- Node.js `>=22.19.0` for `dsh-blips` itself. DSH 0.3.x requires Node
  `^24.22.3 || >=26.13.1` (DSH 0.2.x requires `>=24.9.0`), so use a Node
  version accepted by your DSH release. Verified with Node `26.15.0` and DSH
  `0.3.0-rc.3`.
- The `web` profile (or any profile carrying the Web host, including Desktop).
  Headless profiles stay silent on purpose.
- Audio output on the machine running the DSH Web host.
- Runtime dependency `node-web-audio-api` `^2.2.0` (tested with `2.3.0`) ships
  prebuilt native binaries for macOS, Linux and Windows; no compiler is needed
  for the usual install. On Linux, `2.3.0` needs the PipeWire runtime library
  (`libpipewire-0.3` on Debian/Ubuntu); most desktop PipeWire systems already
  have it.

## Install

From npm:

```sh
dsh plugin --profile web add dsh-blips
```

Then restart `dsh web` (or restart the DSH Desktop app).

From a local checkout while developing:

```sh
npm install
dsh plugin --profile web add /absolute/path/to/dsh-blips
```

## Configuration

Settings live in the profile's `cordis.patch.yml`
(`~/.dsh/profiles/web/cordis.patch.yml`). Edit the row inserted by the bundle
and restart DSH; the plugin reloads through DSH's configuration HMR on later
edits.

```yaml
- id: dsh-blips
  name: dsh-blips
  config:
    enabled: true          # master switch
    mode: discrete         # discrete | density
    master: 1              # volume, 0–4
    waitBeats: true        # 1 Hz heartbeat while waiting on model or tools
```

### Modes

- **discrete** (default): one blip per streamed delta, rate-limited per voice.
  Best when streams are slow or you want to hear individual channels.
- **density**: a fixed 80 ms aggregation clock; amplitude and pitch follow
  token throughput. Best when tokens stream at 50–100/s.

## What you hear

| Voice | Trigger in DSH | Sound |
|---|---|---|
| `text` | `assistant-stream` → `text-delta` | 740 Hz sine, 50 ms |
| `thinking` | `assistant-stream` → `reasoning-delta` | 300 Hz triangle, 90 ms |
| `toolarg` | `assistant-stream` → `tool-call-delta` | 1250 Hz triangle rattle, 20 ms |
| `toolcall` | `session/event` → `tool/call` | 500 → 800 Hz square chirp |
| `toolresult` | `session/event` → `tool/result` | 900 → 450 Hz square chirp |
| `turnend` | main agent goes idle after a completed turn | bundled bell sample |
| `error` | `agent/error`, failed `tool/result` | 170 Hz sawtooth grumble |
| `waitmodel` | waiting on the model | 520/390 Hz triangle pulse, 1 Hz |
| `waittool` | waiting on a tool | 660/990 Hz square pulse, 1 Hz |

Behaviour details:

- **Main sessions only.** Sessions whose header has `origin: "subagent"` are
  completely silent (no stream blips, tool sounds, heartbeat or completion).
- **Completion waits for the whole task.** `turnend` plays only when the main
  agent transitions `running → idle`, i.e. after all steps, tools and queued
  retries are finished. A plain step ending with tool calls does not chime.
- **Errors and aborts.** `agent/error` and failed tool results play the `error`
  voice. A user-aborted turn is silent.
- **Audio stays on the host machine.** Sound plays where `dsh web` runs, not in
  a remote browser. The audio engine lives in a worker thread with a watchdog,
  so a wedged audio device can never freeze the agent loop or the Web host.
- **Self-healing audio.** If the worker fails or the output device changes
  after sleep/wake, `dsh-blips` logs one warning and recreates the worker on
  later sound events with a 5 s → 30 s backoff; `/blips test` forces an
  immediate retry.

## Commands

`/blips` is registered through DSH's human-command registry:

```
/blips                       status: audio worker, mode, volume, heartbeat
/blips on | off
/blips mode discrete|density
/blips volume 0-4
/blips wait on | off
/blips test                  seven voices, then the 1 Hz heartbeat (~5.5 s)
```

Runtime changes apply immediately for the current process only. To persist a
change, edit the `config:` row in `cordis.patch.yml` (see Configuration).

## Development

```sh
npm install
npm test
```

Tests run fully offline: audio is rendered through `OfflineAudioContext` or
driven by stubs, so no sound device is required on CI.

## Credits and license

MIT © 2026 Reed Xia. Portions © 2026 Nicolas Marchildon, from
[`pi-blips`](https://github.com/elecnix/pi-blips) (MIT).

The bundled completion bell is from Mixkit under the Mixkit Sound Effects Free
License; full details are in [ATTRIBUTION.md](ATTRIBUTION.md).
