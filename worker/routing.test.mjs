import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import routing from '../panel/surface-routing.js'
import { normalizeInstalledAgents } from './create-surface.mjs'

const { surfaceKey, surfaceAliases, findSurface } = routing
const local = { hostId: 'local', routeKey: 'local', terminalId: 'term_shared', sessionId: 'same-session', kind: 'agent', agent: 'codex' }
const remote = { ...local, hostId: 'runtime:office', routeKey: 'runtime:office' }
// Coding agents with bundled logos and launch support.
const SUPPORTED_AGENTS = ['claude', 'codex', 'opencode', 'pi', 'omp', 'copilot', 'antigravity', 'goose']
let workerNumber = 0

// Exercise the real worker handlers with only the CLI boundary replaced.
async function loadWorker() {
  const mainUrl = new URL('./main.mjs', import.meta.url)
  let source = await readFile(mainUrl, 'utf8')
  source = source.replace(/from '([^']+)'/g, (_, path) =>
    `from '${path.startsWith('.') ? new URL(path, mainUrl).href : path}'`)
  const runner = /function runOrca\(args, opts = \{\}\) \{[\s\S]*?\n\}/
  assert.match(source, runner)
  source = source.replace(runner, 'function runOrca(args, opts = {}) { return testRunner(args, opts) }')
  source += `
    let testRunner;
    export function setRunner(fn) { testRunner = fn }
    export { cliFleet, fleet, screens, environmentForChat, environmentForTerminal, composeCatalog,
      screenAliasesFor, screenEntry, setScreen, attentionByPane, serializeAttention, lookupSessionIdForTerminal, spawnOrca,
      resolveSurfaceAgent, resolveScreenTarget, launchAgentInWorkspace };
    // instance ${workerNumber++}
  `
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
}

function setFleet(worker, rows) {
  worker.cliFleet.rows = rows
  worker.cliFleet.routes.list = [{ key: 'local', environment: null }]
  worker.fleet.value = { catalog: rows, meta: { stale: true } }
}

test('local and paired copies have separate keys, aliases and fleet matches', () => {
  assert.notEqual(surfaceKey(local), surfaceKey(remote))
  const localAliases = new Set(surfaceAliases(local))
  assert.ok(surfaceAliases(remote).every((key) => !localAliases.has(key)))
  assert.equal(findSurface(local, [remote, local]), local)
  assert.equal(findSurface(remote, [local, remote]), remote)
  assert.equal(findSurface({ ...remote, hostId: 'runtime:unknown', routeKey: null }, [local, remote]), null)
  assert.equal(findSurface({ ...remote, hostId: 'local', routeKey: null }, [remote]), remote)
})

test('collection keys never become environments, even before route discovery', async () => {
  const worker = await loadWorker()
  const groups = [
    { groupId: 'local-group', routeKey: 'groups', hostId: 'local' },
    { groupId: 'remote-group', routeKey: 'groups', hostId: 'runtime:office', botOn: 'office' }
  ]
  setFleet(worker, groups)
  assert.equal(worker.environmentForChat(groups[0]), null)
  assert.equal(worker.environmentForChat(groups[1]), 'office')
  assert.equal(worker.environmentForChat({ botAddress: 'ada', routeKey: 'bots', hostId: 'local' }), null)
})

test('fleet routes repair stale hints and keep local panes local', async () => {
  const worker = await loadWorker()
  setFleet(worker, [local, remote])
  assert.equal(worker.environmentForChat(local), null)
  assert.equal(worker.environmentForChat(remote), 'office')
  assert.equal(worker.environmentForTerminal(local.terminalId, 'local'), null)
  assert.equal(worker.environmentForTerminal(remote.terminalId, 'runtime:office'), 'office')
  setFleet(worker, [{ ...local, sessionId: 'local-only' }, { ...remote, sessionId: 'remote-only' }])
  assert.equal(worker.environmentForChat({ sessionId: 'remote-only', hostId: 'local' }), 'office')
  assert.equal(worker.environmentForChat({ sessionId: 'local-only', hostId: 'runtime:office' }), null)
  setFleet(worker, [{ ...local, hostId: 'workstation-id' }])
  assert.equal(worker.environmentForChat({ ...local, hostId: 'workstation-id' }), null)
})

test('catalog merging retains identical terminal IDs from two hosts', async () => {
  const worker = await loadWorker()
  setFleet(worker, [remote])
  const catalog = worker.composeCatalog({}, { rows: [local], warnings: [], localWorkspaces: 1, remoteWorkspaces: 0, workspaces: 1, scanned: 1, ms: 0 })
  assert.equal(catalog.catalog.length, 2)
  assert.equal(new Set(catalog.catalog.map(surfaceKey)).size, 2)
})

test('provider session IDs are excluded and stale terminal bindings get Orca IDs', async () => {
  const worker = await loadWorker()
  assert.equal(worker.resolveSurfaceAgent({}, { agent: 'opencode', sessionId: 'ses_provider' }).sessionId, null)
  assert.equal(worker.resolveSurfaceAgent({}, { sessionId: 'ses_provider', orcaSessionId: 'orca-id' }).sessionId, 'orca-id')
  setFleet(worker, [local, remote])
  for (const target of [local, remote]) {
    const stale = { ...target, sessionId: 'ses_provider' }
    assert.equal(worker.resolveScreenTarget(stale).sessionId, 'same-session')
    assert.equal(worker.reconcileBinding(stale, [remote, local], null).hostId, target.hostId)
    assert.equal(worker.reconcileBinding(stale, [remote, local], null).sessionId, 'same-session')
  }
  setFleet(worker, [{ ...local, sessionId: null }])
  assert.equal(worker.resolveScreenTarget({ ...local, sessionId: 'ses_provider' }).sessionId, null)
})

test('readScreens reads both copies and send chooses their owning host', async () => {
  const worker = await loadWorker()
  const chats = [
    { ...local, terminalId: null, chatId: local.sessionId },
    { ...remote, terminalId: null, chatId: remote.sessionId }
  ]
  setFleet(worker, chats)
  const calls = []
  worker.setRunner(async (args, opts) => {
    calls.push({ args, environment: opts.environment || null })
    return { ok: true, payload: { entries: [{ kind: 'message', role: 'assistant', text: opts.environment ? 'paired reply' : 'local reply' }] } }
  })
  const handlers = new Map()
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    commands: { register() {} }, events: { on() {} }, settings: { get: async () => null },
    host: { has: () => false, call: async () => ({ value: null }) }, log() {}
  }
  worker.default(orca)
  const result = await handlers.get('agentview.readScreens')({ targets: chats, force: true })
  assert.equal(Object.keys(result.screens).length, 2)
  assert.match(result.screens[surfaceKey(chats[0])].text, /local reply/)
  assert.match(result.screens[surfaceKey(chats[1])].text, /paired reply/)
  assert.deepEqual(calls.map((call) => call.environment), [null, 'office'])
  for (const chat of chats) await handlers.get('agentview.send')({ ...chat, text: 'hello' })
  const sends = calls.filter((call) => call.args[1] === 'send')
  assert.deepEqual(sends.map((call) => call.environment), [null, 'office'])
})

test('terminal alias pushes never overwrite another host', async () => {
  const worker = await loadWorker()
  const orca = { panels: { post() {} } }
  for (const [target, text] of [[local, 'local output'], [remote, 'paired output']]) {
    const key = surfaceKey(target)
    const entry = worker.screenEntry(key)
    entry.aliases = worker.screenAliasesFor(target, key)
    worker.setScreen(orca, key, entry, text, 'chat')
  }
  for (const key of surfaceAliases(local)) assert.equal(worker.screens.get(key).text, 'local output')
  for (const key of surfaceAliases(remote)) assert.equal(worker.screens.get(key).text, 'paired output')
})

test('terminal panes read and send through local host APIs or paired CLI independently', async () => {
  const worker = await loadWorker()
  const terminals = [local, remote].map((target) => ({ ...target, sessionId: null, kind: 'terminal', agent: null }))
  setFleet(worker, terminals)
  const cliCalls = []
  const hostCalls = []
  worker.setRunner(async (args, opts) => {
    cliCalls.push({ args, environment: opts.environment || null })
    return { ok: true, payload: { text: opts.environment ? 'paired terminal' : 'local terminal' } }
  })
  const handlers = new Map()
  worker.default({
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    commands: { register() {} }, events: { on() {} },
    settings: { get: async (name) => name === 'preferScreenCli' ? false : null },
    host: {
      has: (name) => ['terminal.read', 'terminal.sendText'].includes(name),
      call: async (name, input) => { hostCalls.push({ name, input }); return name === 'terminal.read' ? { text: 'local terminal' } : { value: null } }
    }, log() {}
  })
  const result = await handlers.get('agentview.readScreens')({ targets: terminals, force: true })
  assert.match(result.screens[surfaceKey(terminals[0])].text, /local terminal/)
  assert.match(result.screens[surfaceKey(terminals[1])].text, /paired terminal/)
  for (const target of terminals) await handlers.get('agentview.send')({ ...target, text: 'hello', enter: false })
  assert.equal(hostCalls.filter((call) => call.name === 'terminal.sendText').length, 1)
  assert.deepEqual(cliCalls.filter((call) => call.args[1] === 'send').map((call) => call.environment), ['office'])
})

test('CLI explicitly pins local reads despite an inherited paired environment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentview-cli-'))
  const executable = join(dir, 'orca-fixture')
  const previousCommand = process.env.ORCA_CLI_COMMAND
  const previousEnvironment = process.env.ORCA_ENVIRONMENT
  try {
    await writeFile(executable, `#!${process.execPath}
console.log(JSON.stringify({ args: process.argv.slice(2) }))
`)
    await chmod(executable, 0o700)
    process.env.ORCA_CLI_COMMAND = executable
    process.env.ORCA_ENVIRONMENT = 'office'
    const worker = await loadWorker()
    const localRead = await worker.spawnOrca(['agent', 'list', '--json'], {})
    const remoteRead = await worker.spawnOrca(['agent', 'list', '--json'], { environment: 'office' })
    assert.equal(localRead.ok, true)
    assert.deepEqual(localRead.payload.args.slice(-2), ['--environment', 'local'])
    assert.deepEqual(remoteRead.payload.args.slice(-2), ['--environment', 'office'])
  } finally {
    if (previousCommand === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = previousCommand
    if (previousEnvironment === undefined) delete process.env.ORCA_ENVIRONMENT
    else process.env.ORCA_ENVIRONMENT = previousEnvironment
    await rm(dir, { recursive: true, force: true })
  }
})

test('terminal session lookup uses the requested host and refuses ambiguous agents', async () => {
  const worker = await loadWorker()
  setFleet(worker, [local, remote])
  assert.equal(await worker.lookupSessionIdForTerminal('term_shared', 'office'), 'same-session')
  setFleet(worker, [{ ...local, sessionId: null, workspaceId: 'ws' }])
  worker.setRunner(async () => ({ ok: true, payload: { agents: [
    { kind: 'terminal', agent: 'codex', orcaSessionId: 'one', worktreeId: 'ws' },
    { kind: 'terminal', agent: 'codex', orcaSessionId: 'two', worktreeId: 'ws' }
  ] } }))
  assert.equal(await worker.lookupSessionIdForTerminal('term_shared', null), null)
})

test('HTML panel sends two targets for identical session IDs on different hosts', async () => {
  const calls = []
  const node = { querySelector: () => null, classList: { toggle() {} } }
  const context = vm.createContext({
    document: { getElementById: () => node, activeElement: null },
    localStorage: { getItem: () => null }, setTimeout, clearTimeout, requestAnimationFrame: () => 0,
    orca: { plugin: { request: async (name, input) => { calls.push({ name, input }); return { screens: {} } } } }
  })
  vm.runInContext('globalThis.window = globalThis', context)
  vm.runInContext(await readFile(new URL('../panel/agent-identities.js', import.meta.url), 'utf8'), context)
  vm.runInContext(await readFile(new URL('../panel/surface-routing.js', import.meta.url), 'utf8'), context)
  const source = (await readFile(new URL('../panel/app.js', import.meta.url), 'utf8')).replace('\nboot()\n', '\n')
  vm.runInContext(source + '\nglobalThis.panel = { state, screenKey, screenTarget, refreshScreens, syncBindingsFromCatalog };', context)
  const panel = context.panel
  panel.state.catalog = [remote, local]
  panel.state.layout = { panes: [{ id: 'one', binding: local }, { id: 'two', binding: remote }] }
  for (const target of [local, remote]) panel.state.screens[panel.screenKey(target)] = { text: 'ready', source: 'chat', rev: 1 }
  panel.syncBindingsFromCatalog()
  await panel.refreshScreens()
  assert.equal(calls[0].input.targets.length, 2)
  assert.equal(calls[0].input.targets[0].hostId, 'local')
  assert.equal(calls[0].input.targets[1].hostId, 'runtime:office')
  assert.equal(panel.screenKey(local), surfaceKey(local))
  assert.equal(panel.screenKey(remote), surfaceKey(remote))
  assert.equal(panel.screenTarget({ ...local, sessionId: 'ses_provider' }).sessionId, 'same-session')
  assert.equal(panel.screenTarget({ ...remote, sessionId: 'ses_provider' }).hostId, 'runtime:office')
})

test('attention response contains no undefined optional fields', async () => {
  const worker = await loadWorker()
  setFleet(worker, [local])
  const handlers = new Map()
  worker.default({
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    commands: { register() {} }, events: { on() {} }, settings: { get: async () => null },
    host: { has: () => false, call: async () => ({ value: null }) }, log() {}
  })
  worker.attentionByPane.set('pane', { state: 'working', workspaceId: null, title: undefined, terminalId: undefined })
  assert.ok(Object.values(worker.serializeAttention().pane).every((value) => value !== undefined))
  const snapshot = await handlers.get('agentview.getState')({})
  clearTimeout(worker.fleet.refreshTimer)
  assert.deepEqual(snapshot, JSON.parse(JSON.stringify(snapshot)))
})

test('supported coding agents and aliases retain explicit identities without accepting shell titles', async () => {
  const worker = await loadWorker()
  for (const id of [...SUPPORTED_AGENTS, 'cline', 'claude-agent-teams', 'future-agent']) {
    assert.equal(worker.resolveSurfaceAgent({ agentIdentity: id }, null).agentId, id)
    assert.equal(worker.resolveSurfaceAgent({}, { agent: id }).agentId, id)
  }
  assert.equal(worker.resolveSurfaceAgent({ agentIdentity: 'oh-my-pi' }, null).agentId, 'omp')
  assert.equal(worker.resolveSurfaceAgent({ agentIdentity: 'agy' }, null).agentId, 'antigravity')
  assert.equal(worker.resolveSurfaceAgent({ title: 'Oh My Pi — review' }, null).agentId, 'omp')
  assert.equal(worker.resolveSurfaceAgent({ title: 'agy — review' }, null).agentId, 'antigravity')
  assert.equal(worker.resolveSurfaceAgent({ title: 'Goose — review' }, null).agentId, 'goose')
  assert.equal(worker.resolveSurfaceAgent({ title: 'shell' }, null).agentId, null)
  assert.equal(worker.resolveSurfaceAgent({ title: 'future-agent' }, null).agentId, null)
  assert.deepEqual(normalizeInstalledAgents({ agents: SUPPORTED_AGENTS }).map((agent) => agent.id), SUPPORTED_AGENTS)
})

test('all supported coding agents can be launched through local and paired Orca', async () => {
  const worker = await loadWorker()
  const calls = []
  worker.setRunner(async (args, opts) => {
    calls.push({ args, environment: opts.environment || null })
    return { ok: true, payload: { terminalId: 'term_created', outcome: { kind: 'terminal' } } }
  })
  for (const hostId of ['local', 'runtime:office']) {
    for (const agent of SUPPORTED_AGENTS) {
      const surface = await worker.launchAgentInWorkspace({}, { id: 'ws', name: 'ws', hostId }, { agent, prompt: '' })
      assert.equal(surface.agent, agent)
      assert.equal(surface.hostId, hostId)
    }
  }
  assert.deepEqual(calls.map((call) => call.args[call.args.indexOf('--agent') + 1]), [...SUPPORTED_AGENTS, ...SUPPORTED_AGENTS])
  assert.deepEqual(calls.map((call) => call.environment), [...SUPPORTED_AGENTS.map(() => null), ...SUPPORTED_AGENTS.map(() => 'office')])
})

test('all supported coding agents use host transcript support rather than a fixed provider list', async () => {
  const worker = await loadWorker()
  const targets = ['local', 'runtime:office'].flatMap((hostId) => SUPPORTED_AGENTS.map((agent) => ({
    hostId, terminalId: `term_${agent}`, sessionId: `session-${agent}`, agent, kind: 'agent'
  })))
  setFleet(worker, targets)
  const calls = []
  worker.setRunner(async (args, opts) => {
    calls.push({ args, environment: opts.environment || null })
    return { ok: true, payload: { entries: [{ kind: 'message', role: 'assistant', text: 'agent reply' }] } }
  })
  const handlers = new Map()
  worker.default({
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    commands: { register() {} }, events: { on() {} }, settings: { get: async () => null },
    host: { has: () => false, call: async () => ({ value: null }) }, log() {}
  })
  const result = await handlers.get('agentview.readScreens')({ targets, force: true })
  assert.equal(Object.keys(result.screens).length, 16)
  assert.ok(Object.values(result.screens).every((screen) => screen.source === 'chat'))
  assert.ok(calls.every((call) => call.args[0] === 'agent' && call.args[1] === 'read'))
  assert.deepEqual(calls.map((call) => call.environment), [...SUPPORTED_AGENTS.map(() => null), ...SUPPORTED_AGENTS.map(() => 'office')])
})

test('a provider without a transcript falls back to its local or paired terminal', async () => {
  const worker = await loadWorker()
  const targets = ['local', 'runtime:office'].map((hostId) => ({
    hostId, terminalId: 'term_future', sessionId: 'future-session', agent: 'future-agent', kind: 'agent'
  }))
  setFleet(worker, targets)
  worker.setRunner(async (args, opts) => args[0] === 'agent'
    ? { ok: false, error: 'agent_no_transcript: no transcript location' }
    : { ok: true, payload: { text: opts.environment ? 'paired screen' : 'local screen' } })
  const handlers = new Map()
  worker.default({
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    commands: { register() {} }, events: { on() {} }, settings: { get: async () => null },
    host: { has: (name) => name === 'terminal.read', call: async (name) => name === 'terminal.read' ? { text: 'local screen' } : { value: null } }, log() {}
  })
  const result = await handlers.get('agentview.readScreens')({ targets, force: true })
  assert.equal(result.screens[surfaceKey(targets[0])].text, 'local screen')
  assert.equal(result.screens[surfaceKey(targets[1])].text, 'paired screen')
})

test('the panel renders bundled logos for every supported coding agent and its aliases', async () => {
  const context = vm.createContext({ document: { getElementById: () => null }, localStorage: { getItem: () => null }, setTimeout, clearTimeout })
  vm.runInContext('globalThis.window = globalThis', context)
  for (const file of ['agent-icons.js', 'agent-identities.js', 'surface-routing.js']) {
    vm.runInContext(await readFile(new URL(`../panel/${file}`, import.meta.url), 'utf8'), context)
  }
  const source = (await readFile(new URL('../panel/app.js', import.meta.url), 'utf8')).replace('\nboot()\n', '\n')
  vm.runInContext(source + '\nglobalThis.panel = { agentIconId, agentIconHtml, agentGlyph };', context)
  const panel = context.panel
  for (const id of SUPPORTED_AGENTS) {
    assert.equal(panel.agentIconId(id), id)
    const markup = panel.agentIconHtml(id)
    assert.ok(markup && (markup.startsWith('<svg') || markup.includes('data:image/')), id)
  }
  for (const [alias, id] of [['oh-my-pi', 'omp'], ['Oh My Pi', 'omp'], ['agy', 'antigravity'], ['opencode2', 'opencode'], ['claude-agent-teams', 'claude']]) {
    assert.equal(panel.agentIconId(alias), id)
    assert.ok(panel.agentIconHtml(alias), alias)
  }
  assert.equal(panel.agentIconHtml('future-agent'), null)
  assert.ok(panel.agentGlyph('future-agent'))
})
