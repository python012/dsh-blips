# Attribution

`dsh-blips` is a port of [`pi-blips`](https://github.com/elecnix/pi-blips) to
DeepSeek Harness.

## Code

- **pi-blips** — <https://github.com/elecnix/pi-blips>
  - Copyright (c) 2026 Nicolas Marchildon
  - License: MIT (see [LICENSE](./LICENSE))
  - `lib/engine.js`, `lib/wait.js`, `lib/host.js`, and `lib/worker.js` are
    adapted from pi-blips' `extensions/pi-blips/` sources, including the
    sample-backed voice support and the `turnend` sample override.

## Audio asset

- `assets/mixkit-kids-cartoon-close-bells-2256.wav`
  - Title: **Kids Cartoon Close Bells**
  - Source: [Mixkit](https://mixkit.co/)
  - License: [Mixkit Sound Effects Free License](https://mixkit.co/license/#sfxFree)
  - Notes: free for commercial and non-commercial use without attribution.
    Mixkit's license permits embedding the sound in a larger work; the raw
    clip is retained here as part of the plugin's runtime assets. The clip is
    played for the `turnend` voice instead of the synthesized chirp.

## Dependencies

- [`node-web-audio-api`](https://github.com/ircam-ismm/node-web-audio-api) `^2.2.0`
  (tested with `2.3.0`) — BSD-3-Clause, Copyright (c) IRCAM. Bundled as a
  runtime npm dependency with prebuilt native binaries.
- [`@deepseek-ai/schemastery`](https://www.npmjs.com/package/@deepseek-ai/schemastery) —
  MIT, declared as a peer and provided by the DeepSeek Harness installation.
