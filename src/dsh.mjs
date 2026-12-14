// Locating and launching DeepSeek Harness (dsh).
//
// Resolution order:
//   1. DSHO_DSH_CMD   a replacement executable that takes `--json [--session-id id] -` (tests)
//   2. dshRepo        a source checkout, launched through its own tsx (DSHO_DSH_REPO or config)
//   3. dshBin or `dsh` on PATH (DSHO_DSH_BIN or config; npm i -g @deepseek-ai/dsh)
//   4. ~/deepseek-harness as a source checkout
//
// Source launches need TSX_TSCONFIG_PATH pointing at the checkout's tsconfig;
// without it tsx resolves stale lib/ builds whenever the cwd is outside the repo.
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import yaml from 'js-yaml'
import { cfg } from './config.mjs'
import { extractEntries } from './patch.mjs'
import { dshHome, PROFILE, profileDir } from './paths.mjs'
import { DshoError } from './util.mjs'

const MODEL_ALIASES = {
  flash: 'deepseek-flash',
  'v4-flash': 'deepseek-v4-flash',
  // Better than V4 Pro 0813 in the Artificial Analysis index (32 vs 23) at a fraction of the price. DSH 0.3.0's
  // OpenRouter catalog knows this checkpoint; on 0.2.2 profiles served it on the "openrouter-oc" route.
  'v41-flash': 'deepseek-v4.1-flash-1017',
  pro: 'deepseek-v4-pro',
  'v4-pro': 'deepseek-v4-pro',
  vision: 'deepseek-v4-flash-vision-exp',
}
export const EFFORTS = ['off', 'low', 'medium', 'high', 'max']

// Provider routes that list DeepSeek models as "deepseek/<id>" (OpenRouter-style catalogs; "openrouter-oc" is the
// profiles' OpenRouter route for models the installed catalog does not describe yet)
const VENDOR_PREFIXED = new Set(['openrouter', 'openrouter-oc'])
// Provider routes where the DeepSeek aliases (flash, pro ...) exist, so "flash" is a usable fallback
const DEEPSEEK_ROUTES = new Set(['deepseek-official', ...VENDOR_PREFIXED])
const MODEL_KEYS = ['provider', 'model', 'reasoningEffort']

export function resolveModel(model, provider) {
  if (!model) return null
  const id = MODEL_ALIASES[model] ?? model
  // Only DeepSeek ids get the vendor prefix; full ids and other vendors' models pass through
  if (!VENDOR_PREFIXED.has(provider) || id.includes('/') || !id.startsWith('deepseek-')) return id
  // The rolling aliases are "~deepseek/deepseek-flash-latest" there, versioned models "deepseek/<id>"
  return /^deepseek-(flash|pro)$/.test(id) ? `~deepseek/${id}-latest` : `deepseek/${id}`
}

/** First executable named `name` on PATH, or null. On Windows also tries the PATHEXT extensions. */
export function which(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      try {
        accessSync(candidate, constants.X_OK)
        return candidate
      } catch {
        // Not in this PATH entry.
      }
    }
  }
  return null
}

/**
 * Windows: Node refuses to spawn .cmd/.bat files without a shell (CVE-2024-27980), and a
 * shell would re-parse every argument. Read the shim instead and launch its script directly.
 * Handles npm shims (`"%_prog%" "%dp0%\node_modules\...\bin.js" %*`) and the DeepSeek Harness
 * desktop shim (`"%~dp0..\DeepSeek Harness.exe" --expose-internals "%~dp0..\cli.js" %*`
 * with ELECTRON_RUN_AS_NODE=1). Returns null when the shim has an unknown shape.
 */
export function resolveCmdShim(file) {
  const dir = dirname(file)
  const text = readFileSync(file, 'utf8')
  // Backslashes become the platform separator, so the parser is testable on every OS
  const expand = (s) => resolve(s.replace(/%~dp0|%dp0%/gi, dir + sep).replace(/\\/g, sep))
  const line = text.split(/\r?\n/).find((l) => /\.[cm]?js"/i.test(l))
  if (!line) return null
  const quoted = [...line.matchAll(/"([^"]+)"/g)].map((m) => ({ value: m[1], index: m.index }))
  const script = quoted.find((q) => /\.[cm]?js$/i.test(q.value))
  if (!script) return null
  const exe = quoted.find((q) => q.index < script.index && /\.exe$/i.test(q.value) && existsSync(expand(q.value)))
  const flags = exe ? line.slice(exe.index + exe.value.length + 2, script.index).match(/--[\w-]+/g) ?? [] : []
  return {
    cmd: exe ? expand(exe.value) : process.execPath,
    prefix: [...flags, expand(script.value)],
    env: /ELECTRON_RUN_AS_NODE=1/i.test(text) ? { ELECTRON_RUN_AS_NODE: '1' } : {},
  }
}

function sourceLaunch(repo) {
  return {
    kind: 'source',
    where: repo,
    cmd: process.execPath,
    prefix: ['--import', pathToFileURL(join(repo, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs')).href, join(repo, 'apps', 'cli', 'src', 'bin.ts')],
    env: { TSX_TSCONFIG_PATH: join(repo, 'tsconfig.json') },
  }
}

const isCheckout = (repo) => existsSync(join(repo, 'apps', 'cli', 'src', 'bin.ts')) && existsSync(join(repo, 'node_modules', 'tsx'))

/** How to start dsh on this machine, or null when it is not installed. */
export function resolveDsh() {
  if (process.env.DSHO_DSH_CMD) {
    // Scripts go through node: Windows cannot execute a .mjs file directly.
    const custom = process.env.DSHO_DSH_CMD
    const script = /\.[cm]?js$/i.test(custom)
    return { kind: 'custom', where: custom, cmd: script ? process.execPath : custom, prefix: script ? [custom] : [], env: {} }
  }
  const repo = cfg('dshRepo')
  if (repo) return sourceLaunch(repo)
  const bin = cfg('dshBin') || which('dsh')
  if (bin && process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    const shim = resolveCmdShim(bin)
    if (shim) return { kind: 'binary', where: bin, ...shim }
  }
  if (bin) return { kind: 'binary', where: bin, cmd: bin, prefix: [], env: {} }
  const fallback = join(homedir(), 'deepseek-harness')
  if (isCheckout(fallback)) return sourceLaunch(fallback)
  return null
}

export function requireDsh() {
  const dsh = resolveDsh()
  if (!dsh) {
    throw new DshoError('DeepSeek Harness (dsh) not found', 5, 'npm install -g @deepseek-ai/dsh, or dsho config set dshBin|dshRepo <path>')
  }
  return dsh
}

/** Full command line for `dsh <args>`. */
export function dshCommand(args) {
  const dsh = requireDsh()
  return { cmd: dsh.cmd, args: [...dsh.prefix, ...args], env: { ...process.env, ...dsh.env }, dsh }
}

/**
 * API keys that the dsh desktop or web app stored under `refs` in ~/.dsh/.credentials.yaml.
 * Headless dsh reads provider keys only from the environment, so workers get them there.
 * Variables already set in the environment win; values are never printed.
 */
export function credentialEnv() {
  const file = join(dshHome(), '.credentials.yaml')
  if (!existsSync(file)) return {}
  try {
    const refs = yaml.load(readFileSync(file, 'utf8'))?.refs ?? {}
    return Object.fromEntries(
      Object.entries(refs).filter(([key, value]) => /^[A-Z][A-Z0-9_]*$/.test(key) && typeof value === 'string' && value && !process.env[key]),
    )
  } catch {
    return {}
  }
}

export function readDshSettings() {
  const file = join(dshHome(), 'settings.yaml')
  if (!existsSync(file)) return {}
  return yaml.load(readFileSync(file, 'utf8')) ?? {}
}

export function activeProfile() {
  return existsSync(join(profileDir(PROFILE), 'package.json')) ? PROFILE : 'headless'
}

/** The agent-default-model entry of a dsh profile's cordis.patch.yml, or null. Values are never printed. */
export function profileModel(profile = activeProfile()) {
  const file = join(profileDir(profile), 'cordis.patch.yml')
  if (!existsSync(file)) return null
  let entry
  try {
    entry = extractEntries(readFileSync(file, 'utf8'), ['agent-default-model']).at(-1)
  } catch {
    return null // A broken profile shows up in `dsho doctor` (dsh-config).
  }
  const picked = MODEL_KEYS.filter((key) => typeof entry?.config?.[key] === 'string').map((key) => [key, entry.config[key]])
  return picked.length ? Object.fromEntries(picked) : null
}

/**
 * The model dsh uses when dsho changes nothing. A profile's own agent-default-model entry
 * wins over ~/.dsh/settings.yaml in dsh (dsho setup copies that entry into "orchestra").
 */
export function currentModel(profile = activeProfile(), settings = readDshSettings()) {
  return profileModel(profile) ?? settings['agent-default-model'] ?? {}
}

/** Where currentModel() comes from, for `dsho doctor`. */
export function currentModelSource(profile = activeProfile(), settings = readDshSettings()) {
  if (profileModel(profile)) return `profile ${profile}`
  return settings['agent-default-model'] ? '~/.dsh/settings.yaml' : 'dsh default'
}

export const routeLabel = (route) => `${route.provider}/${route.model}${route.reasoningEffort ? ` (${route.reasoningEffort})` : ''}`

/**
 * Provider, model and effort for one job: -m and --effort first, then dsho config
 * `provider`/`model`, then currentModel() (the profile entry, else ~/.dsh/settings.yaml).
 */
export function modelSelection({ model, effort }, current = currentModel()) {
  const provider = cfg('provider') ?? current.provider ?? 'deepseek-official'
  // Model id and effort belong to their provider route: an OpenRouter id means nothing to a local
  // server, and dsh rejects an effort the route does not support (UNSUPPORTED_REASONING_EFFORT).
  const sameRoute = !current.provider || current.provider === provider
  const reasoningEffort = effort ?? (sameRoute ? current.reasoningEffort : undefined)
  const inherited = sameRoute ? current.model : null
  const chosen = resolveModel(model ?? cfg('model'), provider) ?? resolveModel(inherited, provider)
  if (!chosen && !DEEPSEEK_ROUTES.has(provider)) {
    throw new DshoError(`Provider "${provider}" needs a model: pass -m <model id> or set DSHO_MODEL (dsho config set model <id>)`, 2)
  }
  return {
    provider,
    model: chosen ?? resolveModel('flash', provider),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

/**
 * Per-job dsh patch with a different model; returns the patch path and the route.
 * The `agent-default-model` entry is what takes effect: a profile's own entry of that id
 * wins over the settings file, so changing only settings.yaml left every job on the
 * profile's model. dsh replaces that entry's config as a whole, so provider, model and
 * effort all go in. The settings copy keeps ~/.dsh/settings.yaml consistent with it.
 */
function writeModelOverride(jobDir, { model, effort }, profile) {
  if (effort && !EFFORTS.includes(effort)) {
    throw new DshoError(`Invalid effort "${effort}". Allowed: ${EFFORTS.join(', ')}`, 2)
  }
  const settings = readDshSettings()
  const route = modelSelection({ model, effort }, currentModel(profile, settings))
  settings['agent-default-model'] = route
  const settingsPath = join(jobDir, 'settings.yaml')
  // JSON is valid YAML, so the dsh settings loader reads it unchanged.
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 })
  const patchPath = join(jobDir, 'settings.patch.yml')
  writeFileSync(
    patchPath,
    '# dsh-cli: per-job settings with a model override\n' +
      `- id: settings\n  config:\n    path: ${JSON.stringify(settingsPath)}\n    watch: false\n` +
      `- id: agent-default-model\n  config: ${JSON.stringify(route)}\n`,
  )
  return { patchPath, route }
}

/**
 * Command, args and env for one headless run. The task always goes through
 * stdin (positional `-`), so leading dashes and long prompts are safe.
 * `route` is the provider/model the job runs on (null for a custom dsh command).
 */
export function spawnSpec({ sessionId, model, effort, jobDir }) {
  const tail = ['--json', ...(sessionId ? ['--session-id', sessionId] : []), '-']
  const dsh = requireDsh()
  if (dsh.kind === 'custom') return { cmd: dsh.cmd, args: [...dsh.prefix, ...tail], env: { ...process.env }, profile: 'custom', route: null }
  const profile = activeProfile()
  const args = [...dsh.prefix, '--profile', profile]
  let route
  // A configured provider or model needs the per-job override even without -m or --effort
  if (model || effort || cfg('provider') || cfg('model')) {
    const override = writeModelOverride(jobDir, { model, effort }, profile)
    args.push('--patch', override.patchPath)
    route = override.route
  } else {
    // Only for display: dsh picks the model itself here, so this must never fail the job.
    try {
      route = modelSelection({}, currentModel(profile))
    } catch {
      route = null
    }
  }
  args.push(...tail)
  return { cmd: dsh.cmd, args, env: { ...credentialEnv(), ...process.env, ...dsh.env, DSHO_JOB: '1' }, profile, route }
}
