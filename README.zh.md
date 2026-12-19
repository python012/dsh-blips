# dsh-blips

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

[English](README.md) | 中文

**听见你的 DeepSeek Harness 智能体在思考和行动。**

这是一个 DeepSeek Harness（DSH）插件：模型每流式输出一个 token，就播放一声短促的提示音，不同通道使用不同音色：正文、思考、工具参数、工具调用、工具结果、任务完成和错误。你不用盯着屏幕，也能听出模型什么时候从思考切换到写代码、什么时候发起了工具调用、什么时候把任务做完了。

`dsh-blips` 移植自 Nicolas Marchildon 的 [`pi-blips`](https://github.com/elecnix/pi-blips)。完成提示音使用了一个真实的铃声采样，而不是合成音。详见 [ATTRIBUTION.md](ATTRIBUTION.md)。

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

## 环境要求

- DeepSeek Harness `>=0.2.0 <0.4.0`（已在 `0.2.2-rc.5` 与 `0.3.0-rc.3` 上验证）
- Node.js：`dsh-blips` 自身要求 `>=22.19.0`；DSH 0.3.x 要求 Node
  `^24.22.3 || >=26.13.1`（DSH 0.2.x 要求 `>=24.9.0`），请使用你的 DSH
  版本所接受的 Node。已在 Node `26.15.0` + DSH `0.3.0-rc.3` 上验证。
- `web` profile（或任何带 Web Host 的 profile，包括 Desktop）。
  headless profile 会刻意保持静音。
- 运行 DSH Web Host 的那台电脑需要有音频输出设备。
- 运行时依赖 `node-web-audio-api` `^2.2.0`（已用 `2.3.0` 测试），自带
  macOS、Linux、Windows 的预编译原生模块，正常安装不需要编译器。Linux 上
  `2.3.0` 需要 PipeWire 运行时库（Debian/Ubuntu 为 `libpipewire-0.3`），
  大多数使用 PipeWire 的桌面系统已经自带。

## 安装

从 npm 安装：

```sh
dsh plugin --profile web add dsh-blips
```

安装完成后重启 `dsh web`（或重启 DSH Desktop）。

本地开发时从目录安装：

```sh
npm install
dsh plugin --profile web add /absolute/path/to/dsh-blips
```

## 配置

配置写在 profile 的 `cordis.patch.yml`（`~/.dsh/profiles/web/cordis.patch.yml`）。编辑插件插入的那一行，然后重启 DSH；之后的配置修改会通过 DSH 的配置热重载生效。

```yaml
- id: dsh-blips
  name: dsh-blips
  config:
    enabled: true # 总开关
    mode: discrete # discrete | density
    master: 1 # 音量，0–4
    waitBeats: true # 等待模型或工具时每秒一次心跳
```

### 模式说明

- **discrete**（默认）：每个流式 delta 触发一声，每个音色有最小间隔限流。适合较慢的输出，能分辨各个通道。
- **density**：固定 80 ms 聚合时钟；音量和音高随 token 吞吐变化。适合 50–100 token/s 的快速输出。

## 你会听到什么

| 音色         | DSH 中的触发点                         | 声音                        |
| ------------ | -------------------------------------- | --------------------------- |
| `text`       | `assistant-stream` → `text-delta`      | 740 Hz 正弦波，50 ms        |
| `thinking`   | `assistant-stream` → `reasoning-delta` | 300 Hz 三角波，90 ms        |
| `toolarg`    | `assistant-stream` → `tool-call-delta` | 1250 Hz 三角波碎响，20 ms   |
| `toolcall`   | `session/event` → `tool/call`          | 500 → 800 Hz 方波上滑       |
| `toolresult` | `session/event` → `tool/result`        | 900 → 450 Hz 方波下滑       |
| `turnend`    | 主会话正常完成后进入 idle              | 内置铃声采样                |
| `error`      | `agent/error`、失败的 `tool/result`    | 170 Hz 锯齿波低鸣           |
| `waitmodel`  | 等待模型响应                           | 520/390 Hz 三角波脉冲，1 Hz |
| `waittool`   | 等待工具执行                           | 660/990 Hz 方波脉冲，1 Hz   |

行为说明：

- **只让主会话发声。** header 中 `origin: "subagent"` 的子代理会话完全静音（流式提示音、工具音、心跳、完成音都不会响）。
- **任务全部结束才响完成音。** 只有当主 agent 从 `running` 进入 `idle`（所有步骤、工具和排队重试都收尾）时才播放 `turnend`；中间步骤结束或工具调用不会响完成音。
- **错误和中止。** `agent/error` 以及失败的 `tool/result` 会播放 `error` 音；用户主动中止的 turn 不发声。
- **声音在 Host 所在机器播放。** 声音在运行 `dsh web` 的电脑上响，不在远程浏览器里响。音频引擎运行在独立的 worker 线程并带 watchdog，即使音频设备卡死，也不会拖住 agent loop 或 Web Host。
- **音频自动恢复。** 如果 worker 失败，或睡眠/唤醒后输出设备发生变化，`dsh-blips` 会记录一条警告，并在之后的声音事件中按 5 秒 → 30 秒退避自动重建 worker；`/blips test` 会强制立即重试。

## 命令

`/blips` 通过 DSH 的命令注册表注册：

```
/blips                       查看状态：音频 worker、模式、音量、心跳
/blips on | off
/blips mode discrete|density
/blips volume 0-4
/blips wait on | off
/blips test                  依次播放七个音色，再播放 1 Hz 心跳（约 5.5 秒）
```

命令的修改在当前进程内立即生效，不会自动写回配置文件；要持久化，请修改 `cordis.patch.yml` 里的 `config:`（见“配置”）。

## 开发

```sh
npm install
npm test
```

测试完全离线运行：音频通过 `OfflineAudioContext` 渲染或使用桩对象驱动，CI 上不需要音频设备。

## 致谢与许可

MIT © 2026 Reed Xia。部分代码 © 2026 Nicolas Marchildon，来自
[`pi-blips`](https://github.com/elecnix/pi-blips)（MIT）。

内置完成铃声来自 Mixkit，适用 Mixkit Sound Effects Free License；完整说明见 [ATTRIBUTION.md](ATTRIBUTION.md)。
