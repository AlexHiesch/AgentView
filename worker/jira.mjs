import jiraFilters from '../panel/jira-filters.js'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
export function endpoint(value) {
  const url = new URL(String(value || ''))
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Use an HTTPS Jira endpoint')
  if (url.username || url.password || url.hash) throw new Error('Invalid Jira endpoint')
  return url.href.replace(/\/$/, '')
}
export async function jsonRequest(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error('Jira HTTP ' + response.status + (response.status === 401 ? ': reconnect to Jira' : ''))
  let text = '', data; const decoder = new TextDecoder()
  const sse = response.headers.get('content-type')?.includes('text/event-stream')
  const id = sse && options.body ? JSON.parse(options.body).id : undefined
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 2097152) throw new Error('Jira response too large')
    text += decoder.decode(chunk, {stream:true})
    if (sse) {
      let match
      while ((match = /\r?\n\r?\n/.exec(text))) {
        const block = text.slice(0,match.index); text = text.slice(match.index+match[0].length)
        const payload = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
        if (!payload) continue
        const message = JSON.parse(payload)
        if (message.id === id) {data = message; break}
      }
      // Break cancels a long-lived SSE response after our matching result arrives.
      if (data) break
    }
  }
  text += decoder.decode()
  if (sse) {if (!data) throw new Error('MCP response missing request ID')}
  else data = text.trim() ? JSON.parse(text) : null
  return { data, headers: response.headers }
}

function description(value) {
  if (typeof value === 'string') return value.slice(0,16000)
  if (!value || typeof value !== 'object') return ''
  if (value.text) return String(value.text)
  return (value.content || []).map(description).join(value.type === 'doc' ? '\n' : '').slice(0,16000)
}
export function normalizeTicket(issue, config) {
  const fields = issue.fields || issue, key = String(issue.key || '').trim()
  if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) throw new Error('Jira returned an invalid ticket key')
  const status = fields.status || {}, category = status.statusCategory?.key || status.statusCategory?.name || status.category || ''
  const browse = config.browseUrl || (config.transport === 'rest' ? config.url : '')
  const browseUrl = issue.browse_url ? endpoint(issue.browse_url) : browse ? endpoint(browse) + '/browse/' + encodeURIComponent(key) : ''
  const assignee = fields.assignee, priority = fields.priority
  const sprintFields = Object.entries(fields).filter(([name]) => name === 'sprint' || name === 'sprints' || name === config.sprintField)
  const sprints = sprintFields.flatMap(([,value]) => Array.isArray(value) ? value : value ? [value] : []).map(value => {
    if (value && typeof value === 'object') return {id:String(value.id || ''),name:String(value.name || value.id || ''),state:String(value.state || '')}
    const text = String(value), id = text.match(/(?:^|,)id=(\d+)/)?.[1], name = text.match(/(?:^|,)name=([^,\]]+)/)?.[1]
    return {id:id || '',name:name || text,state:text.match(/(?:^|,)state=([^,\]]+)/)?.[1] || ''}
  })
  return { assignee:typeof assignee === 'string' ? assignee : assignee?.displayName || assignee?.display_name || assignee?.name || '', priority:typeof priority === 'string' ? priority : priority?.name || '', project:fields.project?.name || fields.project?.key || key.split('-')[0], sprints, key, summary: String(fields.summary || key).slice(0,1000), description: description(fields.description), status: String(status.name || 'Unknown'), category: /done|complete/i.test(category) ? 'done' : /progress|indeterminate/i.test(category) ? 'progress' : 'todo', browseUrl, updated: String(fields.updated || ''), syncedAt: Date.now(), error: null }
}
function unpack(result) {
  if (!result || result.isError) throw new Error('Jira MCP tool failed')
  let value = result.structuredContent ?? (result.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n')
  // Some MCP servers expose their JSON return as {result: "<JSON>"}.
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value) } catch { throw new Error('Jira MCP tool returned non-JSON content') }
    } else if (value && typeof value === 'object' && Object.hasOwn(value, 'result') && !Object.hasOwn(value, 'issues') && !value.key && !value.issue) {
      value = value.result
    } else break
  }
  if (!value || typeof value !== 'object') throw new Error('Jira MCP tool returned an invalid result')
  return value
}

export class JiraClient {
  constructor(config, token) { this.config = config; this.token = token; this.id = 0 }
  async rpc(method, params, notification = false) {
    const id = ++this.id
    const headers = { 'Content-Type':'application/json', Accept:'application/json, text/event-stream', Authorization:'Bearer ' + this.token }
    if (this.session) headers['Mcp-Session-Id'] = this.session
    if (this.protocol) headers['MCP-Protocol-Version'] = this.protocol
    const {data, headers: returned} = await jsonRequest(this.config.url, { method:'POST', headers, body:JSON.stringify({jsonrpc:'2.0', ...(!notification ? {id} : {}), method, params}) })
    if (returned.get('Mcp-Session-Id')) this.session = returned.get('Mcp-Session-Id')
    if (notification) return
    if (data?.id !== id || data?.error) throw new Error('Jira MCP request failed')
    return data.result
  }
  async ready() {
    if (this.initialized) return
    const init = await this.rpc('initialize', {protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'AgentView',version:'1.7.0'}})
    this.protocol = init.protocolVersion
    await this.rpc('notifications/initialized', {}, true)
    const names = new Set(); this.tools = []; let cursor; let pages = 0
    do { const page = await this.rpc('tools/list', cursor ? {cursor} : {}); for (const tool of page.tools || []) {names.add(tool.name); this.tools.push(tool)}; cursor = page.nextCursor; if (++pages > 50) throw new Error('Too many MCP tool pages') } while (cursor)
    for (const name of [this.config.searchTool || 'jira_search', this.config.issueTool || 'jira_get_issue']) if (!names.has(name)) throw new Error('Jira MCP tool unavailable: ' + name)
    this.initialized = true
  }
  async rest(path, body) {
    const authorization = this.config.email ? 'Basic ' + Buffer.from(this.config.email + ':' + this.token).toString('base64') : 'Bearer ' + this.token
    return (await jsonRequest(this.config.url + '/rest/api/' + (this.config.apiVersion || '3') + '/' + path, {method:body ? 'POST' : 'GET', headers:{Authorization:authorization, Accept:'application/json', 'Content-Type':'application/json'}, ...(body ? {body:JSON.stringify(body)} : {})})).data
  }
  async ticketFields(includeSprints) {
    const fields=['summary','status','updated','assignee','priority','project']
    if (includeSprints) {
      try {
        let definitions=[]
        if(this.config.transport==='mcp') {
          await this.ready()
          if(this.tools.some(t=>t.name==='jira_search_fields')) {
            const data=unpack(await this.rpc('tools/call',{name:'jira_search_fields',arguments:{keyword:'Sprint',limit:10}}))
            definitions=Array.isArray(data)?data:data.fields || []
          }
        } else definitions=await this.rest('field')
        this.sprintField=definitions.find(f=>/gh-sprint/.test(f.schema?.custom || '') || f.name==='Sprint')?.id
        if(this.sprintField)fields.push(this.sprintField)
      } catch { /* Jira Software fields are optional. */ }
    }
    return fields
  }
  async list(input = {}) {
    const jql = input.filters ? jiraFilters.buildJql(input.filters) : String(input.jql || 'assignee = currentUser() ORDER BY updated DESC').slice(0,4000)
    const fields = await this.ticketFields(input.includeSprints)
    let result
    if (this.config.transport === 'mcp') {
      await this.ready()
      result = unpack(await this.rpc('tools/call', {name:this.config.searchTool || 'jira_search', arguments:{jql, fields:fields.join(','), limit:25, start_at:Number(input.startAt) || 0, ...(input.pageToken ? {page_token:input.pageToken} : {})}}))
    } else result = await this.rest(this.config.apiVersion === '2' ? 'search' : 'search/jql', {jql, fields, maxResults:25, ...(this.config.apiVersion === '2' ? {startAt:Number(input.startAt)||0} : input.pageToken ? {nextPageToken:input.pageToken} : {})})
    if (!Array.isArray(result?.issues)) throw new Error('Jira search returned an invalid ticket list')
    return {issues:result.issues.map(issue => normalizeTicket(issue,{...this.config,sprintField:this.sprintField})), total:result.total ?? null, pageToken:result.nextPageToken || result.next_page_token || null, startAt:Number(input.startAt)||0, hasMore:result.isLast === false || Boolean(result.nextPageToken || result.next_page_token) || Number(result.total) > (Number(input.startAt)||0)+(result.issues || []).length}
  }
  async projects() {
    let result
    if (this.config.transport === 'mcp') {
      await this.ready()
      const tool = this.tools.find(tool => ['jira_get_all_projects','jira_get_projects','jira_list_projects'].includes(tool.name) && !(tool.inputSchema?.required || []).length)
      if (!tool) return []
      result = unpack(await this.rpc('tools/call', {name:tool.name, arguments:{}}))
    } else result = await this.rest(this.config.apiVersion === '2' ? 'project' : 'project/search?maxResults=100')
    const projects = Array.isArray(result) ? result : result.projects || result.values || []
    return projects.filter(project => project.key).map(project => ({key:String(project.key),name:String(project.name || project.key)}))
  }
  async sprints(projects = []) {
    const selected = jiraFilters.list(projects)
    if (!selected.length) return []
    const out = new Map(), deadline=Date.now()+80000
    let boardsRead=0
    const pages = async (read, names) => {
      const all=[]; let start=0
      for (let n=0;n<5 && Date.now()<deadline;n++) {
        const data=await read(start), rows=Array.isArray(data)?data:names.map(name=>data[name]).find(Array.isArray)||[]
        all.push(...rows)
        if (Array.isArray(data) || data.isLast === true || data.is_last === true || !rows.length || Number(data.total || 0) <= start+rows.length && data.isLast !== false && data.is_last !== false) break
        start+=rows.length
      }
      return all
    }
    if (this.config.transport === 'mcp') {
      await this.ready()
      if (!this.tools.some(t=>t.name==='jira_get_agile_boards') || !this.tools.some(t=>t.name==='jira_get_sprints_from_board')) return []
      for (const project of selected.slice(0,10)) {
        const boards=await pages(start=>this.rpc('tools/call',{name:'jira_get_agile_boards',arguments:{project_key:project,board_type:'scrum',limit:50,start_at:start}}).then(unpack),['boards','values'])
        for (const board of boards.slice(0,10)) {
          if(boardsRead++>=10 || Date.now()>=deadline)break
          const rows=await pages(start=>this.rpc('tools/call',{name:'jira_get_sprints_from_board',arguments:{board_id:String(board.id),state:'active,future,closed',limit:50,start_at:start}}).then(unpack),['sprints','values'])
          for (const sprint of rows) if(sprint.id)out.set(String(sprint.id),{id:String(sprint.id),name:String(sprint.name || sprint.id),state:String(sprint.state || ''),project})
        }
      }
    } else {
      const authorization=this.config.email?'Basic '+Buffer.from(this.config.email+':'+this.token).toString('base64'):'Bearer '+this.token
      const agile=path=>jsonRequest(this.config.url+'/rest/agile/1.0/'+path,{headers:{Authorization:authorization,Accept:'application/json'}}).then(r=>r.data)
      for (const project of selected.slice(0,10)) {
        const boards=await pages(start=>agile('board?type=scrum&maxResults=50&startAt='+start+'&projectKeyOrId='+encodeURIComponent(project)),['values'])
        for (const board of boards.slice(0,10)) {
          if(boardsRead++>=10 || Date.now()>=deadline)break
          const rows=await pages(start=>agile('board/'+encodeURIComponent(board.id)+'/sprint?maxResults=50&startAt='+start+'&state=active,future,closed'),['values'])
          for (const sprint of rows) if(sprint.id)out.set(String(sprint.id),{id:String(sprint.id),name:String(sprint.name || sprint.id),state:String(sprint.state || ''),project})
        }
      }
    }
    return [...out.values()]
  }
  async get(key) {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) throw new Error('Invalid Jira key')
    let issue
    if (this.config.transport === 'mcp') { await this.ready(); issue = unpack(await this.rpc('tools/call', {name:this.config.issueTool || 'jira_get_issue',arguments:{issue_key:key,fields:'summary,status,description,updated,assignee,priority,project',comment_limit:0}})) }
    else issue = await this.rest('issue/' + encodeURIComponent(key) + '?fields=summary,status,description,updated,assignee,priority,project')
    return normalizeTicket(issue.issue || issue,this.config)
  }
}
export async function beginOAuth(config, onToken) {
  const resource = (await jsonRequest(new URL(config.url).origin + '/.well-known/oauth-protected-resource')).data
  const issuer = endpoint(resource.authorization_servers?.[0])
  const metadata = (await jsonRequest(issuer + '/.well-known/oauth-authorization-server')).data
  if (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes('S256')) throw new Error('Jira OAuth server requires PKCE S256 support')
  const authorizationEndpoint = endpoint(metadata.authorization_endpoint), tokenEndpoint = endpoint(metadata.token_endpoint)
  const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url')
  let clientId, redirectUri, timer, finished = false
  const server = createServer(async (req,res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {res.writeHead(400); res.end('Invalid callback'); return}
    if (finished) {res.writeHead(409); res.end(); return}
    finished = true
    try {
      if (!url.searchParams.get('code')) throw new Error('Sign-in cancelled')
      const {data} = await jsonRequest(tokenEndpoint, {method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code:url.searchParams.get('code'),client_id:clientId,redirect_uri:redirectUri,code_verifier:verifier,resource:config.url}).toString()})
      if (!data.access_token) throw new Error('Missing access token')
      await onToken(null, {...data,clientId,tokenEndpoint,resource:config.url,expiresAt:Date.now()+(data.expires_in || 3600)*1000})
      res.end('Connected to Jira. You can close this window.')
    } catch {await onToken(new Error('Jira sign-in failed')); res.writeHead(400); res.end('Jira sign-in failed. Return to AgentView to retry.')}
    finally {clearTimeout(timer); server.close()}
  })
  await new Promise((resolve,reject) => {server.once('error',reject); server.listen(0,'127.0.0.1',resolve)})
  try {
    redirectUri = 'http://127.0.0.1:' + server.address().port + '/callback'
    const registration = (await jsonRequest(endpoint(metadata.registration_endpoint), {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'AgentView',redirect_uris:[redirectUri],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})})).data
    clientId = registration.client_id
    if (!clientId) throw new Error('OAuth registration failed')
    const url = new URL(authorizationEndpoint)
    for (const [key,value] of Object.entries({response_type:'code',client_id:clientId,redirect_uri:redirectUri,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',scope:(resource.scopes_supported || ['mcp']).join(' '),resource:config.url})) url.searchParams.set(key,value)
    timer = setTimeout(() => {finished = true; server.close(); void onToken(new Error('Jira sign-in expired'))}, 5*60000)
    timer.unref()
    return {url:url.href,cancel(){finished=true;clearTimeout(timer);server.close()}}
  } catch (error) {server.close();throw error}
}
export async function refreshOAuth(secret) {
  if (!secret.refresh_token || Date.now() < secret.expiresAt - 60000) return secret
  const {data} = await jsonRequest(secret.tokenEndpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:secret.refresh_token,client_id:secret.clientId,resource:secret.resource}).toString()})
  if (!data.access_token) throw new Error('Reconnect to Jira')
  return {...secret,...data,expiresAt:Date.now()+(data.expires_in || 3600)*1000}
}
