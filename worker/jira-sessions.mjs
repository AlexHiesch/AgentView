import { createHash } from 'node:crypto'
import { JiraClient, endpoint, beginOAuth, refreshOAuth } from './jira.mjs'
const CONFIG_KEY = 'agentview.jira', SECRET_KEY = 'jira.credentials'
export function registerJira(orca, handle, {loadStore, saveStore, normalizeSession, makeEmptyPane, publicStore, activeLayoutView}) {
  let revision = 0, oauth = null, pending = false, authError = null, syncPromise = null, mutation = Promise.resolve()
  const serial = fn => { const next = mutation.then(fn); mutation = next.catch(() => {}); return next }
  const readConfig = async () => (await orca.host.call('storage.get',{key:CONFIG_KEY}))?.value || null
  const result = store => ({store:publicStore(store),layout:activeLayoutView(store)})
  const check = captured => {if (captured !== revision) throw new Error('Jira connection changed; retry')}
  const client = () => serial(async () => {
    const captured = revision, config = await readConfig()
    if (!config) throw new Error('Connect to Jira first')
    const raw = (await orca.host.call('secrets.get',{key:SECRET_KEY}))?.value
    if (!raw) throw new Error('Reconnect to Jira')
    let secret = JSON.parse(raw)
    if (secret.connectionId && secret.connectionId !== config.id) throw new Error('Reconnect to Jira')
    if (secret.refresh_token) {
      const next = await refreshOAuth(secret)
      check(captured)
      if (next !== secret) await orca.host.call('secrets.set',{key:SECRET_KEY,value:JSON.stringify(next)})
      secret = next
    }
    check(captured)
    return {client:new JiraClient(config,secret.access_token),config,captured}
  })
  function configFrom(input) {
    const transport = input?.transport === 'rest' ? 'rest' : 'mcp'
    const config = {transport,url:endpoint(input?.url),browseUrl:input?.browseUrl ? endpoint(input.browseUrl) : '',email:transport === 'rest' ? String(input?.email || '').trim().slice(0,320) : '',apiVersion:input?.apiVersion === '2' ? '2' : '3',searchTool:String(input?.searchTool || 'jira_search').slice(0,100),issueTool:String(input?.issueTool || 'jira_get_issue').slice(0,100)}
    config.id = createHash('sha256').update(JSON.stringify([transport,config.url,config.email])).digest('hex').slice(0,24)
    return config
  }
  handle('agentview.jiraStatus',async () => ({config:await readConfig(),pending,error:authError}))
  handle('agentview.jiraConnect',input => serial(async () => {
    const config = configFrom(input)
    const protection = await orca.host.call('secrets.protection',{})
    if (protection.status !== 'os-keyring') throw new Error('Encrypted credential storage is unavailable')
    ++revision; const captured = revision; oauth?.cancel(); oauth = null; pending = false; authError = null
    if (input?.auth === 'oauth') {
      if (config.transport !== 'mcp') throw new Error('Browser sign-in requires MCP')
      pending = true
      try {
        oauth = await beginOAuth(config, (error,secret) => serial(async () => {
          if (captured !== revision) return
          pending = false; authError = error?.message || null
          if (error) return
          await orca.host.call('secrets.set',{key:SECRET_KEY,value:JSON.stringify({...secret,connectionId:config.id})})
          await orca.host.call('storage.set',{key:CONFIG_KEY,value:config})
        }))
        return {authorizationUrl:oauth.url,pending:true}
      } catch (error) {pending = false; authError = error.message; throw error}
    }
    const token = String(input?.token || '').trim()
    if (!token) throw new Error('Token required')
    // Verify read access before replacing the saved connection.
    await new JiraClient(config,token).list()
    await orca.host.call('secrets.set',{key:SECRET_KEY,value:JSON.stringify({access_token:token,connectionId:config.id})})
    await orca.host.call('storage.set',{key:CONFIG_KEY,value:config})
    return {config,pending:false}
  }))
  handle('agentview.jiraDisconnect',() => serial(async () => {
    ++revision; oauth?.cancel(); oauth = null; pending = false; authError = null
    await orca.host.call('secrets.delete',{key:SECRET_KEY})
    await orca.host.call('storage.set',{key:CONFIG_KEY,value:null})
    return {config:null}
  }))
  handle('agentview.jiraProjects',async () => {
    const {client:api,captured} = await client(); const projects = await api.projects(); check(captured); return {projects}
  })
  handle('agentview.jiraSprints',async input => {
    const {client:api,captured} = await client(); const sprints = await api.sprints(input?.projects || []); check(captured); return {sprints}
  })
  handle('agentview.jiraList',async input => {
    const {client:api,captured} = await client(); const page = await api.list(input); check(captured); return page
  })
  function upsertTicket(store,ticket,connectionId) {
    let session=store.sessions.find(s=>s.ticket?.connectionId===connectionId && s.ticket.key===ticket.key)
    if (!session) {session=normalizeSession({name:ticket.key,ticket:{...ticket,connectionId},panes:[makeEmptyPane(0)]},ticket.key);store.sessions.push(session)}
    else session.ticket={...ticket,connectionId}
    return session
  }
  handle('agentview.jiraImportMany',async input => {
    const keys=[...new Set(Array.isArray(input?.keys)?input.keys:[])].map(String)
    if(!keys.length || keys.length>100 || keys.some(key=>!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)))throw new Error('Select between 1 and 100 valid tickets')
    const deadline=Date.now()+90000, {client:api,config,captured}=await client(), store=await loadStore(orca), imported=[],failed=[]
    if(config.transport==='mcp')await api.ready()
    check(captured)
    for(let offset=0;offset<keys.length;offset+=3) {
      const batch=keys.slice(offset,offset+3)
      const responses=await Promise.allSettled(batch.map(key=>Date.now()<deadline?api.get(key):Promise.reject(new Error('Import timed out; retry remaining tickets'))))
      check(captured)
      for(let i=0;i<batch.length;i++) {
        const response=responses[i],key=batch[i]
        if(response.status==='rejected') {failed.push({key,error:response.reason.message});continue}
        const reused=store.sessions.some(s=>s.ticket?.connectionId===config.id && s.ticket.key===key),session=upsertTicket(store,response.value,config.id)
        imported.push({key,id:session.id,reused})
      }
      await saveStore(orca,store)
    }
    return {...result(store),imported,failed}
  })
  handle('agentview.jiraImport',async input => {
    const {client:api,config,captured} = await client()
    const ticket = await api.get(String(input?.key || '')); check(captured)
    const store = await loadStore(orca); check(captured)
    const session = upsertTicket(store,ticket,config.id)
    store.activeSessionId = session.id
    await saveStore(orca,store)
    return result(store)
  })
  handle('agentview.jiraSync',() => {
    if (syncPromise) return syncPromise
    syncPromise = (async () => {
      const captured = revision, config = await readConfig(), store = await loadStore(orca)
      check(captured)
      for (const session of store.sessions) if (session.ticket && session.ticket.connectionId !== config?.id) session.ticket = {...session.ticket,error:'Jira connection inactive'}
      if (!config) {await saveStore(orca,store); return result(store)}
      const linked = store.sessions.filter(s => s.ticket?.connectionId === config.id)
      if (!linked.length) return result(store)
      let api, connectionError
      try {api = (await client()).client} catch (error) {connectionError = error}
      check(captured)
      // Fetch each distinct ticket once; apply metadata only to still-existing sessions.
      for (const key of new Set(linked.map(s => s.ticket.key))) {
        let ticket, error = connectionError
        if (!error) try {ticket = await api.get(key)} catch (err) {error = err}
        check(captured)
        for (const session of store.sessions) if (session.ticket?.connectionId === config.id && session.ticket.key === key) {
          session.ticket = ticket ? {...ticket,connectionId:config.id} : {...session.ticket,error:error.message,failedAt:Date.now()}
        }
      }
      await saveStore(orca,store)
      return result(store)
    })().finally(() => {syncPromise = null})
    return syncPromise
  })
}
