;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.AgentViewWorkspacePicker = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const host = w => w.hostId || 'local'
  const key = w => JSON.stringify([host(w), w.id])
  const label = w => [w.projectName || 'Other workspaces', w.branch || w.name, w.hostKind === 'local' || host(w) === 'local' ? 'This Mac' : w.hostLabel || host(w)].join(' · ')
  function matches(w, query) {
    return [w.name,w.branch,w.projectName,w.path,w.hostLabel,host(w)].filter(Boolean).join(' ').toLowerCase().includes(String(query || '').toLowerCase().trim())
  }
  function preferred(workspaces, panes, prefs = {}) {
    for (const pane of [...(panes || [])].reverse()) {
      const b = pane.binding
      if (!b?.workspaceId) continue
      const found = workspaces.find(w => w.id === b.workspaceId && host(w) === (b.hostId || 'local'))
      if (found) return key(found)
    }
    for (const recent of prefs.recentLocations || [{id:prefs.workspaceId,hostId:prefs.hostId || 'local'}]) {
      const found = workspaces.find(w => key(w) === key(recent))
      if (found) return key(found)
    }
    const first = workspaces.find(w => host(w) === 'local') || workspaces[0]
    return first ? key(first) : ''
  }
  function groups(workspaces, query = '') {
    const hosts = new Map()
    for (const w of workspaces.filter(w => matches(w,query))) {
      const hostKey = host(w), project = w.projectName || 'Other workspaces'
      if (!hosts.has(hostKey)) hosts.set(hostKey,{id:hostKey,name:hostKey === 'local' ? 'This Mac' : w.hostLabel || hostKey,projects:new Map()})
      const group = hosts.get(hostKey)
      if (!group.projects.has(project)) group.projects.set(project,[])
      group.projects.get(project).push(w)
    }
    return [...hosts.values()].sort((a,b) => a.id === b.id ? 0 : a.id === 'local' ? -1 : b.id === 'local' ? 1 : a.name.localeCompare(b.name)).map(h => ({...h,projects:[...h.projects].sort((a,b)=>a[0].localeCompare(b[0])).map(([name,items])=>({name,items:items.sort((a,b)=>(a.branch || a.name).localeCompare(b.branch || b.name))}))}))
  }
  return {key,label,preferred,groups,matches}
})
