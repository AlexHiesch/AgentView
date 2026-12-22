import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { JiraClient, normalizeTicket, endpoint, beginOAuth, refreshOAuth } from './jira.mjs'
import { registerJira } from './jira-sessions.mjs'
import jiraFilters from '../panel/jira-filters.js'
async function http(t, handler) {
  const server = createServer(async (req,res) => {
    let text = ''; for await (const chunk of req) text += chunk
    try {await handler(req,res,text)} catch (error) {res.writeHead(500);res.end(JSON.stringify({error:error.message}))}
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => {server.closeAllConnections();server.close()})
  return 'http://127.0.0.1:' + server.address().port
}
const issue = {key:'TEST-1',fields:{summary:'Build it',status:{name:'In review',statusCategory:{key:'indeterminate'}},description:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Details'}]}]}}}
function send(res, value) {res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value))}
test('normalizes REST ADF and flattened MCP tickets; rejects unsafe URLs', () => {
  assert.equal(normalizeTicket(issue,{url:'https://jira.example',transport:'rest'}).description,'Details')
  const ticket = normalizeTicket({key:'ABC-2',summary:'MCP',status:{name:'Completed',category:'Done'},browse_url:'https://jira.example/browse/ABC-2'},{transport:'mcp'})
  assert.equal(ticket.category,'done');assert.equal(ticket.status,'Completed')
  assert.throws(() => endpoint('javascript:alert(1)'));assert.throws(() => endpoint('https://user:token@example.com'))
})
test('REST Cloud pagination and basic credentials; Server bearer search',async t => {
  const calls = []
  const url = await http(t,(req,res,body) => {calls.push({url:req.url,auth:req.headers.authorization,body:body ? JSON.parse(body) : null});send(res,req.url.includes('issue/') ? issue : {issues:[issue],nextPageToken:'next',isLast:false})})
  const client = new JiraClient({transport:'rest',url,email:'me@example.com'},'token')
  const page = await client.list();assert.equal(page.pageToken,'next');assert.equal(page.hasMore,true)
  await client.list({pageToken:'next'});await client.get('TEST-1')
  assert.equal(calls[0].url,'/rest/api/3/search/jql');assert.equal(calls[1].body.nextPageToken,'next')
  assert.equal(calls[0].auth,'Basic ' + Buffer.from('me@example.com:token').toString('base64'))
  await new JiraClient({transport:'rest',url,apiVersion:'2'},'server-token').list({startAt:25})
  assert.equal(calls[3].url,'/rest/api/2/search');assert.equal(calls[3].body.startAt,25);assert.equal(calls[3].auth,'Bearer server-token')
})
test('MCP initializes session, discovers tools and reads JSON and SSE results',async t => {
  const methods = []
  const url = await http(t,(req,res,text) => {
    const body = JSON.parse(text);methods.push(body.method)
    assert.equal(req.headers.authorization,'Bearer token')
    if (body.method === 'initialize') {res.setHeader('Mcp-Session-Id','session');send(res,{jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2025-06-18'}});return}
    assert.equal(req.headers['mcp-session-id'],'session')
    if (body.method === 'notifications/initialized') {res.writeHead(202);res.end();return}
    const result = body.method === 'tools/list' ? {tools:[{name:'jira_search'},{name:'jira_get_issue'}]} : body.params.name === 'jira_search' ? {structuredContent:{issues:[issue],total:26}} : {content:[{type:'text',text:JSON.stringify(issue)}]}
    res.setHeader('Content-Type','text/event-stream');res.write('event: message\ndata: ' + JSON.stringify({jsonrpc:'2.0',id:body.id,result}) + '\n\n')
  })
  const client = new JiraClient({transport:'mcp',url},'token')
  assert.equal((await client.list()).hasMore,true);assert.equal((await client.get('TEST-1')).status,'In review')
  assert.deepEqual(methods,['initialize','notifications/initialized','tools/list','tools/call','tools/call'])
})
test('MCP JSON result wrappers retain search tickets, pagination and imported issue details', async t => {
  const page = {total:22,start_at:0,max_results:1,issues:[issue]}
  const url = await http(t,(req,res,text) => {
    const body = JSON.parse(text)
    if (body.method === 'notifications/initialized') {res.writeHead(202);res.end();return}
    let result
    if (body.method === 'initialize') result = {protocolVersion:'2025-06-18'}
    else if (body.method === 'tools/list') result = {tools:[{name:'jira_search'},{name:'jira_get_issue'}]}
    else {
      const payload = body.params.name === 'jira_search' ? page : issue
      result = {structuredContent:{result:JSON.stringify(payload)},content:[{type:'text',text:JSON.stringify(payload)}]}
    }
    send(res,{jsonrpc:'2.0',id:body.id,result})
  })
  const client = new JiraClient({transport:'mcp',url},'token')
  const found = await client.list({jql:'assignee = currentUser() ORDER BY updated DESC'})
  assert.equal(found.issues.length,1);assert.equal(found.issues[0].key,'TEST-1');assert.equal(found.total,22);assert.equal(found.hasMore,true)
  assert.equal((await client.get('TEST-1')).description,'Details')
})
test('unexpected search payloads report an error while a valid empty list remains empty', async () => {
  const client = new JiraClient({transport:'mcp',url:'https://jira.example/mcp'},'token')
  client.ready = async () => {}
  for (const structuredContent of [{result:'not JSON'}, {result:JSON.stringify({message:'Search unavailable'})}, {issues:null}]) {
    client.rpc = async () => ({structuredContent})
    await assert.rejects(client.list(),/non-JSON|invalid ticket list/)
  }
  client.rpc = async () => ({structuredContent:{result:JSON.stringify({issues:[],total:0})}})
  const page = await client.list();assert.equal(page.issues.length,0);assert.equal(page.hasMore,false)
})
test('OAuth loopback callback checks state, sends PKCE verifier and refreshes',async t => {
  let redirect, challenge, tokenBody, resolveToken
  const received = new Promise(resolve => {resolveToken = resolve})
  let url
  url = await http(t,(req,res,text) => {
    if (req.url.includes('oauth-protected-resource')) return send(res,{authorization_servers:[url]})
    if (req.url.includes('oauth-authorization-server')) return send(res,{authorization_endpoint:url+'/authorize',token_endpoint:url+'/token',registration_endpoint:url+'/register',code_challenge_methods_supported:['S256']})
    if (req.url === '/register') {redirect=JSON.parse(text).redirect_uris[0];return send(res,{client_id:'test-client'})}
    tokenBody = new URLSearchParams(text);send(res,{access_token:'access',refresh_token:'refresh',expires_in:3600})
  })
  const flow = await beginOAuth({url:url+'/mcp'},(error,token) => {resolveToken({error,token})})
  t.after(() => flow.cancel())
  const authorization = new URL(flow.url);challenge=authorization.searchParams.get('code_challenge')
  assert.equal((await fetch(redirect+'?state=wrong&code=bad')).status,400)
  assert.equal((await fetch(redirect+'?state='+authorization.searchParams.get('state')+'&code=code')).status,200)
  const {error,token} = await received;assert.equal(error,null);assert.equal(token.access_token,'access')
  assert.equal(createHash('sha256').update(tokenBody.get('code_verifier')).digest('base64url'),challenge)
  assert.equal(tokenBody.get('resource'),url+'/mcp')
  await refreshOAuth({...token,expiresAt:0});assert.equal(tokenBody.get('grant_type'),'refresh_token')
})
function harness(config, token, store) {
  const handlers = new Map(), storage = new Map([['agentview.jira',config]]), secrets = new Map([['jira.credentials',JSON.stringify({access_token:token})]])
  const orca = {host:{call:async (name,input) => {
    if (name === 'secrets.protection') return {status:'os-keyring'}
    const map = name.startsWith('secrets.') ? secrets : storage
    if (name.endsWith('.get')) return {value:map.get(input.key)}
    if (name.endsWith('.set')) {map.set(input.key,structuredClone(input.value));return {ok:true}}
    if (name.endsWith('.delete')) {map.delete(input.key);return {ok:true}}
    throw new Error(name)
  }}}
  registerJira(orca,(name,fn)=>handlers.set(name,fn),{loadStore:async()=>store,saveStore:async()=>{},normalizeSession:raw=>({...raw,id:'imported-'+raw.ticket?.key}),makeEmptyPane:()=>({id:'pane-1',binding:null}),publicStore:s=>structuredClone(s),activeLayoutView:s=>structuredClone(s.sessions.find(x=>x.id===s.activeSessionId))})
  return {call:(name,input)=>handlers.get('agentview.'+name)(input),storage,secrets}
}
test('import deduplicates; sync preserves panes and active session; failures retain status',async t => {
  let fail = false
  const url = await http(t,(req,res)=> {if (fail) {res.writeHead(503);res.end();return}send(res,issue)})
  const store = {activeSessionId:'main',sessions:[{id:'main',name:'Main',panes:[{id:'main-pane'}]}]}
  const h = harness({id:'conn',url,transport:'rest'},'token',store)
  await h.call('jiraImport',{key:'TEST-1'});store.sessions[1].panes[0].binding={hostId:'paired',terminalId:'terminal'}
  await h.call('jiraImport',{key:'TEST-1'});assert.equal(store.sessions.length,2);assert.equal(store.sessions[1].panes[0].binding.hostId,'paired')
  store.activeSessionId='main';await h.call('jiraSync');assert.equal(store.activeSessionId,'main')
  fail=true;await h.call('jiraSync');assert.equal(store.sessions[1].ticket.status,'In review');assert.match(store.sessions[1].ticket.error,/503/)
  await h.call('jiraDisconnect');await h.call('jiraSync');assert.equal(h.secrets.size,0);assert.match(store.sessions[1].ticket.error,/inactive/)
})
test('a disconnected in-flight import cannot create or select a session',async t => {
  let release, started
  const gate = new Promise(resolve=>{release=resolve}), ready=new Promise(resolve=>{started=resolve})
  const url = await http(t,async(req,res)=>{started();await gate;send(res,issue)})
  const store={activeSessionId:'main',sessions:[{id:'main',panes:[]}]},h=harness({id:'conn',url,transport:'rest'},'token',store)
  const importing=h.call('jiraImport',{key:'TEST-1'});await ready;await h.call('jiraDisconnect');release()
  await assert.rejects(importing,/connection changed/);assert.equal(store.sessions.length,1);assert.equal(store.activeSessionId,'main')
})
test('ticket survives actual session normalize, board save and duplication',async () => {
  const mainUrl = new URL('./main.mjs',import.meta.url)
  let source = await readFile(mainUrl,'utf8')
  source=source.replace(/from '([^']+)'/g,(_,path)=>"from '"+(path.startsWith('.') ? new URL(path,mainUrl).href : path)+"'")
  source+='\nexport { normalizeSession, publicStore, activeLayoutView };'
  const worker=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
  const ticket=normalizeTicket(issue,{transport:'rest',url:'https://jira.example'})
  const session=worker.normalizeSession({id:'main',ticket,panes:[{id:'pane',title:'Pane',binding:null}]})
  const store={version:3,activeSessionId:'main',sessions:[session]}
  assert.deepEqual(worker.publicStore(store).sessions[0].ticket,ticket);assert.deepEqual(worker.activeLayoutView(store).ticket,ticket)
  assert.deepEqual(worker.normalizeSession(structuredClone(session)).ticket,ticket)
  const handlers=new Map()
  worker.default({panels:{handle:(n,fn)=>handlers.set(n,fn),post:()=>{}},commands:{register:()=>{}},events:{on:()=>{}},host:{call:async(name)=>name==='storage.get'?{value:store}:{ok:true}}})
  await handlers.get('agentview.setLayout')({layout:{panes:session.panes,mode:'fixed',cols:2,rows:2}})
  const duplicated=await handlers.get('agentview.duplicateSession')({id:'main'})
  assert.deepEqual(duplicated.layout.ticket,ticket)
})
test('panel status refresh preserves dirty panes, active tab and drafts',async () => {
  const state={dirty:true,store:{activeSessionId:'main',sessions:[{id:'main',ticket:{status:'Open'}}]},layout:{panes:[{id:'unsaved'}]},composeUnsent:{unsaved:'draft'}}
  const context=vm.createContext({state,document:{hidden:false},request:async()=>({store:{activeSessionId:'other',sessions:[{id:'main',ticket:{status:'Completed'}}]},layout:{panes:[]}}),renderSessions:()=>{}})
  vm.runInContext(await readFile(new URL('../panel/jira.js',import.meta.url),'utf8'),context)
  await vm.runInContext('syncJira()',context)
  assert.equal(state.store.sessions[0].ticket.status,'Completed');assert.equal(state.store.activeSessionId,'main');assert.equal(state.layout.panes[0].id,'unsaved');assert.equal(state.composeUnsent.unsaved,'draft');assert.equal(state.dirty,true)
})

test('simple Jira filters include unassigned backlog and quote project/status names', () => {
  assert.equal(jiraFilters.buildJql(), 'assignee = currentUser() ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all',project:'TEST',status:'progress'}), 'project = "TEST" AND statusCategory = "In Progress" ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'backlog',project:'TEST',status:'done'}), 'project = "TEST" AND statusCategory = "To Do" ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'unassigned'}), 'assignee IS EMPTY ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all',status:'status:Ready for Review'}), 'status = "Ready for Review" ORDER BY updated DESC')
  const escaped = jiraFilters.buildJql({view:'all',project:'Project "name"'})
  assert.equal(escaped, 'project = ' + JSON.stringify('Project "name"') + ' ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all'}),'ORDER BY updated DESC')
})
test('REST applies simple filters server-side and lists available project keys/names', async t => {
  const calls = []
  const url = await http(t,(req,res,text) => {
    calls.push({url:req.url,body:text ? JSON.parse(text) : null})
    send(res,req.url.includes('/project') ? req.url.endsWith('/project') ? [{key:'TEST',name:'Example Space'}] : {values:[{key:'TEST',name:'Example Space'}]} : {issues:[],total:0})
  })
  const cloud = new JiraClient({transport:'rest',url},'token')
  await cloud.list({filters:{view:'backlog',project:'TEST'}})
  assert.equal(calls[0].body.jql,'project = "TEST" AND statusCategory = "To Do" ORDER BY updated DESC')
  assert.deepEqual(await cloud.projects(),[{key:'TEST',name:'Example Space'}])
  assert.deepEqual(await new JiraClient({transport:'rest',url,apiVersion:'2'},'token').projects(),[{key:'TEST',name:'Example Space'}])
  assert.equal(calls[1].url,'/rest/api/3/project/search?maxResults=100');assert.equal(calls[2].url,'/rest/api/2/project')
})
test('MCP lists projects only when a supported read tool needs no required arguments', async () => {
  const client = new JiraClient({transport:'mcp',url:'https://jira.example/mcp'},'token')
  client.ready = async () => {}; client.tools = [{name:'jira_get_all_projects',inputSchema:{type:'object'}}]
  client.rpc = async(method,params) => {
    assert.equal(params.name,'jira_get_all_projects');assert.deepEqual(params.arguments,{})
    return {structuredContent:{result:JSON.stringify([{key:'TEST',name:'Example Space'}])}}
  }
  assert.deepEqual(await client.projects(),[{key:'TEST',name:'Example Space'}])
  client.tools[0].inputSchema.required = ['project'];assert.deepEqual(await client.projects(),[])
  client.tools = [];assert.deepEqual(await client.projects(),[])
})

test('sprint filters support active, future, closed, empty, name and numeric ID', () => {
  for (const [sprint,clause] of [['open','sprint IN openSprints()'],['future','sprint IN futureSprints()'],['closed','sprint IN closedSprints()'],['none','sprint IS EMPTY']]) {
    assert.equal(jiraFilters.buildJql({view:'all',project:'TEST',sprint}), 'project = "TEST" AND ' + clause + ' ORDER BY updated DESC')
  }
  assert.equal(jiraFilters.buildJql({view:'all',sprint:'specific',sprintValue:'123'}),'sprint = 123 ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'unassigned',sprint:'specific',sprintValue:'Release Sprint'}),'assignee IS EMPTY AND sprint = "Release Sprint" ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all',sprint:'specific',sprintValue:'Sprint "Q1"'}),'sprint = ' + JSON.stringify('Sprint "Q1"') + ' ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all',sprint:''}),'ORDER BY updated DESC')
  assert.throws(() => jiraFilters.buildJql({sprint:'specific',sprintValue:'  '}),/Enter a sprint/)
})
test('an unavailable Jira sprint field fails explicitly; Any does not query sprint', async t => {
  const url = await http(t,(req,res,text) => {
    const query = JSON.parse(text).jql
    if (query.includes('sprint ')) {res.writeHead(400);res.end();return}
    send(res,{issues:[issue],total:1})
  })
  const client = new JiraClient({transport:'rest',url},'token')
  await assert.rejects(client.list({filters:{view:'all',sprint:'open'}}),/HTTP 400/)
  assert.equal((await client.list({filters:{view:'all',sprint:''}})).issues.length,1)
})

test('multi-select Jira filters OR values within a field and AND different fields', () => {
  const jql=jiraFilters.buildJql({view:'unassigned',projects:['UX','DEV'],statuses:['todo','status:In Review'],sprints:['open','none','id:42']})
  assert.equal(jql,'project IN ("UX", "DEV") AND assignee IS EMPTY AND (statusCategory = "To Do" OR status = "In Review") AND (sprint IN openSprints() OR sprint IS EMPTY OR sprint = 42) ORDER BY updated DESC')
  assert.equal(jiraFilters.buildJql({view:'all',projects:['UX','UX'],statuses:['done','done']}),'project = "UX" AND statusCategory = "Done" ORDER BY updated DESC')
})
test('bulk import preserves active board, reuses sessions and reports partial failures',async t=>{
  const url=await http(t,(req,res)=>{const key=req.url.match(/issue\/([^?]+)/)[1];if(key==='TEST-3'){res.writeHead(503);res.end();return}send(res,{...issue,key})})
  const linked={id:'existing',name:'My board',ticket:{key:'TEST-1',connectionId:'conn'},panes:[{id:'pair-pane',binding:{hostId:'remote',terminalId:'term'}}]}
  const store={activeSessionId:'existing',sessions:[linked]},h=harness({id:'conn',url,transport:'rest'},'token',store)
  const result=await h.call('jiraImportMany',{keys:['TEST-1','TEST-2','TEST-3','TEST-2']})
  assert.equal(result.imported.length,2);assert.equal(result.failed.length,1);assert.equal(result.failed[0].key,'TEST-3');assert.equal(result.imported[0].reused,true)
  assert.equal(store.activeSessionId,'existing');assert.equal(store.sessions.length,2);assert.equal(linked.panes[0].binding.hostId,'remote');assert.equal(linked.name,'My board')
  await h.call('jiraImportMany',{keys:['TEST-2']});assert.equal(store.sessions.length,2)
})
test('bulk import from a disconnected connection cannot add sessions',async t=>{
  let release,started;const gate=new Promise(r=>{release=r}),ready=new Promise(r=>{started=r})
  const url=await http(t,async(req,res)=>{started();await gate;send(res,issue)})
  const store={activeSessionId:'main',sessions:[{id:'main',panes:[]}]},h=harness({id:'conn',url,transport:'rest'},'token',store)
  const importing=h.call('jiraImportMany',{keys:['TEST-1']});await ready;await h.call('jiraDisconnect');release()
  await assert.rejects(importing,/connection changed/);assert.equal(store.sessions.length,1)
})
test('REST and wrapped MCP fixtures retain table metadata and sprint IDs',async()=>{
  const rest=JSON.parse(await readFile(new URL('./fixtures/jira-rest-search.json',import.meta.url),'utf8'))
  const ticket=normalizeTicket(rest.issues[0],{transport:'rest',url:'https://jira.example',sprintField:'customfield_10020'})
  assert.equal(ticket.assignee,'Example User');assert.equal(ticket.priority,'High');assert.equal(ticket.project,'UX Project');assert.equal(ticket.sprints[0].id,'42')
  const mcp=JSON.parse(await readFile(new URL('./fixtures/jira-mcp-search.json',import.meta.url),'utf8'))
  const client=new JiraClient({transport:'mcp',url:'https://jira.example/mcp'},'token');client.ready=async()=>{};client.rpc=async()=>mcp
  const page=await client.list();assert.equal(page.issues[0].assignee,'Example User');assert.equal(page.issues[0].browseUrl,'https://jira.example/browse/UX-1')
})
test('MCP sprint names are read through discovered board and sprint tools',async()=>{
  const client=new JiraClient({transport:'mcp',url:'https://jira.example/mcp'},'token');client.ready=async()=>{};client.tools=[{name:'jira_get_agile_boards'},{name:'jira_get_sprints_from_board'}]
  client.rpc=async(method,params)=>{const payload=params.name==='jira_get_agile_boards'?{boards:[{id:7}],total:1}:{sprints:[{id:42,name:'Sprint 42',state:'active'}],isLast:true};return {structuredContent:{result:JSON.stringify(payload)}}}
  assert.deepEqual(await client.sprints(['UX']),[{id:'42',name:'Sprint 42',state:'active',project:'UX'}])
  client.tools=[];assert.deepEqual(await client.sprints(['UX']),[])
})
test('sprint column discovers its custom field ID instead of assuming one',async()=>{
  const client=new JiraClient({transport:'mcp',url:'https://jira.example/mcp'},'token');client.ready=async()=>{};client.tools=[{name:'jira_search_fields'}]
  client.rpc=async(method,params)=>{if(params.name==='jira_search_fields')return {structuredContent:{result:JSON.stringify([{id:'customfield_54321',name:'Sprint',schema:{custom:'com.pyxis.greenhopper.jira:gh-sprint'}}])}};assert.ok(params.arguments.fields.includes('customfield_54321'));return {structuredContent:{issues:[{...issue,fields:{...issue.fields,customfield_54321:[{id:42,name:'Sprint 42'}]}}]}}}
  const page=await client.list({includeSprints:true});assert.equal(page.issues[0].sprints[0].name,'Sprint 42')
})
