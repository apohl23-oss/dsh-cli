# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- `--effort medium` for routes whose model entry maps a medium reasoning level (for example an `openrouter-oc` entry with `medium: medium`); dsh still refuses it where the route does not support it.
- `--budget <dur>` (run, batch, research, materials, continue) and the `budget` config key: the worker gets its time budget with start time and deadline as local clock times, written when the job really starts (also for queued batch jobs), and is told to save its deliverable early and in parts; without `-t` the job stops a quarter of the budget later, at least 5 minutes. `dsho status` shows budget and deadline.
- `setup` copies the model provider settings (`llm-pi-ai`, `agent-default-model`) from the source profile into `orchestra`; `--no-llm` opts out.
- `provider` and `model` config keys (`DSHO_PROVIDER`, `DSHO_MODEL`) for the provider route and the default model of every job, shared by the headless and web backends; with `openrouter`, short DeepSeek names map to `deepseek/<id>` catalog ids and other ids pass through unchanged.
- Headless workers receive provider keys that the desktop or web app stored under `refs` in `~/.dsh/.credentials.yaml` (the environment wins).

### Fixed
- `-m`, `--effort`, `provider` and `model` had no effect on headless jobs when the dsh profile has its own `agent-default-model` entry (as `orchestra` does after `dsho setup` copied it): that entry wins over the settings file, which was all the per-job patch changed, so every job ran on the profile's model while `status` showed the requested one. The per-job patch now sets `agent-default-model` itself. The current model comes from the profile entry, else `~/.dsh/settings.yaml`; its model id and effort are only inherited on the same provider route, and a non-DeepSeek provider without a model is an error instead of a DeepSeek id.
- `status` shows the provider/model/effort a job was started with (`route` in job.json and `--json`), `doctor` shows what jobs without `-m` run on and where that comes from.
- Job and batch ids created in the same millisecond could repeat (4 random characters after the clock), and `createJob` would then reuse the other job's folder; about 1 in 10,000 batches of 20 jobs. The time part is now a per-process logical clock that always moves forward, and the random characters are unbiased (`randomInt` instead of `byte % 36`). This also ends the occasional failure of the `newId` test.
- Windows: `dshBin` can be a `.cmd` shim (npm or the DeepSeek Harness desktop app); `which` tries `.exe`/`.cmd`/`.bat`; workers run without console windows; `cancel` ends the whole process tree through `System32\taskkill.exe` and never signals a PID again once the worker has exited; skills are linked with junctions, which need no admin rights, and copied where a junction cannot reach (network shares).
- Tests run on Windows (no hard-coded `/` paths, CRLF checkouts, isolated home directory).

## [0.1.0] - 2026-10-07

### Added
- `run`, `batch`, `research` and `materials` to start DeepSeek Harness jobs in workspace folders, alone or as parallel batches.
- Web backend: jobs run as sessions inside a running DSH web UI (one workspace per batch, named sessions), with `ui start`, `ui login` and `ui`.
- Headless backend with the `orchestra` profile created by `setup` (research MCP servers copied from another profile, curated skills).
- `status`, `ls`, `wait`, `result`, `logs`, `files`, `continue`, `cancel`, `collect` with text and `--json` output and stable exit codes.
- `capture shot|scroll`: Playwright screenshots and frame-stepped 1080p scroll videos with cookie, overlay and ad handling plus a watchdog.
- `skill install`: the `dsh-orchestration` Agent Skill for Claude Code, Codex, OpenCode, Pi and other harnesses.
- `config`, `doctor`, `guide`, `ws init`.

[0.1.0]: https://github.com/nicremo/dsh-cli/releases/tag/v0.1.0
