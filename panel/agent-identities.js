'use strict'

// Shared identity aliases; launch choices still come from Orca's installed roster.
;(function (root) {
  const aliases = {
    'github-copilot': 'copilot',
    github_copilot: 'copilot',
    'openai-codex': 'codex',
    openai: 'codex',
    'claude-code': 'claude',
    claude_code: 'claude',
    qwen: 'qwen-code',
    'open-code': 'opencode',
    open_code: 'opencode',
    'oh-my-pi': 'omp',
    'oh my pi': 'omp',
    ohmypi: 'omp',
    agy: 'antigravity'
  }

  function normalizeAgentId(value) {
    const raw = String(value || '').trim().toLowerCase()
    if (Object.hasOwn(aliases, raw)) return aliases[raw]
    return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(raw) ? raw : null
  }

  function agentIconKey(value) {
    const id = normalizeAgentId(value)
    const iconAliases = {
      opencode2: 'opencode',
      'claude-agent-teams': 'claude',
      dsb: 'dsh',
      gpt: 'codex'
    }
    return Object.hasOwn(iconAliases, id) ? iconAliases[id] : id
  }

  const api = { normalizeAgentId, agentIconKey }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.AgentViewAgents = api
})(globalThis)
