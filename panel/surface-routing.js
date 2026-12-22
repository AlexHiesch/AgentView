'use strict'

// Shared by the HTML panel and Node worker so cache keys and fleet matches agree.
;(function (root) {
  function surfaceHost(target) {
    if (target?.routeKey?.startsWith('runtime:')) return target.routeKey
    if (target?.hostId?.startsWith('runtime:')) return target.hostId
    if (target?.botOn) return `runtime:${target.botOn}`
    return target?.hostId || 'local'
  }

  function surfaceKey(target) {
    if (!target) return null
    const host = surfaceHost(target)
    if (target.groupId) return JSON.stringify([host, 'group', String(target.groupId)])
    const session = target.chatId || target.sessionId
    if (session) return JSON.stringify([host, 'chat', String(session)])
    if (target.terminalId) return JSON.stringify([host, 'terminal', String(target.terminalId)])
    if (target.botAddress) return JSON.stringify([host, 'bot', String(target.botAddress)])
    return null
  }

  function surfaceAliases(target) {
    if (!target) return []
    const hostId = surfaceHost(target)
    return [...new Set([
      surfaceKey(target),
      target.terminalId ? surfaceKey({ hostId, terminalId: target.terminalId }) : null,
      target.chatId ? surfaceKey({ hostId, chatId: target.chatId }) : null,
      target.sessionId ? surfaceKey({ hostId, sessionId: target.sessionId }) : null,
      target.botAddress ? surfaceKey({ hostId, botAddress: target.botAddress }) : null
    ].filter(Boolean))]
  }

  function findSurface(target, rows) {
    if (!target) return null
    const session = target.chatId || target.sessionId
    let matches = rows.filter((row) => {
      if (target.groupId) return row.groupId === target.groupId
      if (session) return row.chatId === session || row.sessionId === session
      if (target.terminalId) return row.terminalId === target.terminalId
      return target.botAddress && row.botAddress === target.botAddress
    })
    // A terminal may have reported a new session since this pane was saved.
    if (!matches.length && session && target.terminalId) {
      matches = rows.filter((row) => row.terminalId === target.terminalId)
    }
    const host = surfaceHost(target)
    const exact = matches.find((row) => surfaceHost(row) === host)
    if (exact) return exact
    // Repair a stale host hint only when the identity belongs to one host.
    if (new Set(matches.map(surfaceHost)).size === 1) return matches[0]
    return null
  }

  const api = { surfaceHost, surfaceKey, surfaceAliases, findSurface }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.ViewSurfaceRouting = api
})(globalThis)
