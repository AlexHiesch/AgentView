'use strict'
let jiraTimer=null,jiraAuthTimer=null,jiraBusy=false,jiraSearchRevision=0,jiraQuery='',jiraPage=null
const jiraUi={rows:[],selected:new Set(),columns:[],projects:new Map(),statuses:new Set(),connectionId:null,filters:null,saved:[],importing:false,metadataRevision:0}
const jid=id=>document.getElementById('jira-'+id)
function jiraFilters() {return {projects:jiraUi.filters.project.selected(),view:jid('view-filter').value,statuses:jiraUi.filters.status.selected(),sprints:jiraUi.filters.sprint.selected()}}
function updateJiraFilters() {
  const custom=jid('custom-jql').checked,backlog=jid('view-filter').value==='backlog'
  for(const name of ['project','status','sprint'])jiraUi.filters[name].disable(custom || name==='status'&&backlog)
  jid('view-filter').disabled=custom;jid('add-sprint').disabled=custom;jid('sprint-value').disabled=custom
  jid('jql').disabled=!custom
  if(!custom)jid('jql').value=window.AgentViewJiraFilters.buildJql(jiraFilters())
  saveLocal('agentview.jiraFilters',{...jiraFilters(),custom,jql:jid('jql').value})
}
function renderJiraProjects() {jiraUi.filters.project.add([...jiraUi.projects].map(([value,label])=>({value,label:label===value?value:value+' · '+label})))}
async function loadJiraProjects() {
  const revision=++jiraUi.metadataRevision
  try {const r=await request('agentview.jiraProjects',{},120000);if(revision!==jiraUi.metadataRevision)return;for(const p of r.projects||[])jiraUi.projects.set(p.key,p.name);renderJiraProjects()}catch{/* Free-text project entry remains available. */}
}
async function loadJiraSprints() {
  const projects=jiraUi.filters.project.selected(),signature=JSON.stringify(projects),revision=jiraUi.metadataRevision
  if(!projects.length){jid('error').textContent='Choose a project to find its sprints.';return}
  const button=jid('load-sprints');button.disabled=true;button.textContent='Finding…'
  try {
    const r=await request('agentview.jiraSprints',{projects},120000)
    if(revision!==jiraUi.metadataRevision||signature!==JSON.stringify(jiraUi.filters.project.selected()))return
    jiraUi.filters.sprint.add((r.sprints||[]).map(s=>({value:'id:'+s.id,label:s.name+' · '+s.state+' · #'+s.id})))
    jid('error').textContent=r.sprints?.length?'':'No sprints reported. You can still enter a sprint name or ID.'
    jid('sprint-filter').querySelector('details').open=true
  }catch(error){jid('error').textContent=formatError(error)}finally{button.disabled=false;button.textContent='Find sprints'}
}
function renderJiraSavedViews() {
  const select=jid('saved-view'),current=select.value
  select.innerHTML='<option value="">Custom view</option><option value="builtin-active">My active sprint</option><option value="builtin-backlog">Unassigned backlog</option>'
  for(const v of jiraUi.saved){const o=document.createElement('option');o.value=v.id;o.textContent=v.name;select.append(o)}
  select.value=current
}
function applyJiraView(v) {
  jiraUi.filters.project.set(v.projects || []);jiraUi.filters.status.set(v.statuses || []);jiraUi.filters.sprint.set(v.sprints || [])
  jid('view-filter').value=v.view || 'assigned';jid('custom-jql').checked=Boolean(v.custom);if(v.jql)jid('jql').value=v.jql
  updateJiraFilters();void jiraList()
}
function saveJiraView() {
  let input=jid('view-name')
  if(input.classList.contains('hidden')){input.classList.remove('hidden');input.focus();return}
  const name=input.value.trim();if(!name){input.focus();return}
  const previous=jiraUi.saved.find(v=>v.name===name),view={id:previous?.id || 'view-'+Date.now(),name,...jiraFilters(),custom:jid('custom-jql').checked,jql:jid('jql').value}
  jiraUi.saved=[...jiraUi.saved.filter(v=>v.id!==view.id),view];saveLocal('agentview.jiraSavedViews',jiraUi.saved);renderJiraSavedViews();jid('saved-view').value=view.id;input.classList.add('hidden');input.value=''
}
function renderJiraColumns() {
  const container=jid('column-options');container.replaceChildren()
  for(const [key,name]of Object.entries(window.AgentViewJiraTable.columns)) {
    const label=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.checked=jiraUi.columns.includes(key);box.disabled=key==='key'
    box.onchange=()=>{jiraUi.columns=window.AgentViewJiraTable.normalizeColumns(box.checked?[...jiraUi.columns,key]:jiraUi.columns.filter(k=>k!==key));saveLocal('agentview.jiraColumns',jiraUi.columns);renderJiraTable();if(key==='sprints'&&box.checked)void jiraList()}
    label.append(box,document.createTextNode(name));container.append(label)
  }
}
function linkedJiraSession(key) {return (state.store?.sessions || []).find(s=>s.ticket?.connectionId===jiraUi.connectionId&&s.ticket.key===key)}
function renderJiraSelection() {
  jid('import-selected').disabled=!jiraUi.selected.size||jiraUi.importing
  jid('import-selected').textContent=jiraUi.importing?'Importing…':'Import selected'+(jiraUi.selected.size?' ('+jiraUi.selected.size+')':'')
  jid('result-count').textContent=jiraUi.rows.length+(jiraPage?.total!=null?' of '+jiraPage.total:'')+' tickets'+(jiraUi.selected.size?' · '+jiraUi.selected.size+' selected':'')
}
async function openJiraSession(issue) {
  await runSessionOp(async()=>{
    try {
      await flushPersist();const existing=linkedJiraSession(issue.key)
      applySessionResult(await request(existing?'agentview.switchSession':'agentview.jiraImport',existing?{id:existing.id}:{key:issue.key},120000))
      state.dirty=false;state.selectedPaneIds.clear();render(true);jid('modal').classList.add('hidden');void refreshScreens()
    }catch(error){jid('error').textContent=formatError(error);throw error}
  })
}
async function importSelectedJira() {
  if(jiraUi.importing||!jiraUi.selected.size)return
  const keys=[...jiraUi.selected],connectionId=jiraUi.connectionId
  jiraUi.importing=true;renderJiraSelection();jid('error').textContent=''
  try {await runSessionOp(async()=>{
    try {
      await flushPersist();const result=await request('agentview.jiraImportMany',{keys},150000)
      if(connectionId!==jiraUi.connectionId)return
      // Bulk import adds sessions while preserving the board and current tab.
      if(result.store)state.store={...result.store,activeSessionId:state.store?.activeSessionId || result.store.activeSessionId}
      for(const item of result.imported||[])jiraUi.selected.delete(item.key)
      jid('error').textContent=(result.failed||[]).map(f=>f.key+': '+f.error).join('\n')
      renderSessions();renderJiraTable()
    }catch(error){jid('error').textContent=formatError(error)}
  })}finally{jiraUi.importing=false;renderJiraSelection()}
}
function renderJiraTable() {
  const container=jid('list'),scroll=container.scrollTop,focusKey=document.activeElement?.closest?.('[data-jira-key]')?.dataset.jiraKey
  container.replaceChildren()
  if(!jiraUi.rows.length){container.textContent='No tickets';renderJiraSelection();return}
  const table=document.createElement('table');table.className='jira-table';const head=document.createElement('thead'),tr=document.createElement('tr'),selectCell=document.createElement('th'),all=document.createElement('input')
  all.type='checkbox';all.setAttribute('aria-label','Select loaded tickets');all.checked=jiraUi.rows.every(r=>jiraUi.selected.has(r.key));all.indeterminate=!all.checked&&jiraUi.rows.some(r=>jiraUi.selected.has(r.key))
  all.onchange=()=>{for(const r of jiraUi.rows)if(all.checked)jiraUi.selected.add(r.key);else jiraUi.selected.delete(r.key);renderJiraTable()};selectCell.append(all);tr.append(selectCell)
  for(const key of jiraUi.columns){const th=document.createElement('th');th.textContent=window.AgentViewJiraTable.columns[key];tr.append(th)}
  const actionHeader=document.createElement('th');actionHeader.textContent='Actions';tr.append(actionHeader);head.append(tr);table.append(head)
  const body=document.createElement('tbody')
  for(const issue of jiraUi.rows) {
    const row=document.createElement('tr');row.dataset.jiraKey=issue.key;row.tabIndex=0;row.classList.toggle('selected',jiraUi.selected.has(issue.key))
    const cell=document.createElement('td'),box=document.createElement('input');box.type='checkbox';box.checked=jiraUi.selected.has(issue.key);box.setAttribute('aria-label','Select '+issue.key)
    box.onchange=()=>{if(box.checked)jiraUi.selected.add(issue.key);else jiraUi.selected.delete(issue.key);renderJiraTable()};cell.append(box);row.append(cell)
    for(const key of jiraUi.columns) {
      const td=document.createElement('td');td.className='jira-col-'+key
      if(key==='key'&&issue.browseUrl){const link=document.createElement('a');link.href=issue.browseUrl;link.textContent=issue.key;link.onclick=e=>{e.preventDefault();void orca.shell.openExternal(issue.browseUrl)};td.append(link)}
      else if(key==='status')td.innerHTML=ticketBadge(issue)
      else if(key==='sprints')td.textContent=(issue.sprints || []).map(s=>s.name).join(', ') || '—'
      else td.textContent=issue[key] || (key==='assignee'?'Unassigned':'—')
      td.title=td.textContent;row.append(td)
    }
    const actions=document.createElement('td'),open=document.createElement('button');open.className='btn';open.textContent=linkedJiraSession(issue.key)?'Open session':'Import';open.onclick=()=>void openJiraSession(issue);actions.append(open)
    if(issue.browseUrl){const copy=document.createElement('button');copy.className='btn ghost';copy.textContent='Copy link';copy.onclick=async()=>{try{await copyText(issue.browseUrl);copy.textContent='Copied'}catch(error){jid('error').textContent=formatError(error)}};actions.append(copy)}
    row.append(actions)
    row.onkeydown=e=>{
      if(e.target!==row)return
      if(e.key===' '){e.preventDefault();box.checked=!box.checked;box.onchange()}
      else if(e.key==='Enter'){e.preventDefault();if(issue.browseUrl)void orca.shell.openExternal(issue.browseUrl);else void openJiraSession(issue)}
      else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();(e.key==='ArrowDown'?row.nextElementSibling:row.previousElementSibling)?.focus()}
    }
    body.append(row)
  }
  table.append(body);container.append(table);container.scrollTop=scroll
  if(focusKey)[...body.children].find(r=>r.dataset.jiraKey===focusKey)?.focus({preventScroll:true})
  renderJiraSelection()
}
async function jiraList(append=false) {
  const revision=++jiraSearchRevision,query=jid('custom-jql').checked?{jql:jid('jql').value}:{filters:jiraFilters()},signature=JSON.stringify(query)
  if(signature!==jiraQuery)append=false
  jid('error').textContent='';jid('search-busy').classList.remove('hidden');jid('next').disabled=true
  try {
    const page=await request('agentview.jiraList',{...query,includeSprints:jiraUi.columns.includes('sprints'),...(append&&jiraPage?{startAt:jiraPage.startAt+jiraPage.issues.length,pageToken:jiraPage.pageToken}:{})},120000)
    if(revision!==jiraSearchRevision)return
    jiraQuery=signature;jiraPage=page;jiraUi.rows=window.AgentViewJiraTable.mergeRows(jiraUi.rows,page.issues,append)
    for(const issue of page.issues) {
      const project=issue.key.split('-')[0];if(!jiraUi.projects.has(project))jiraUi.projects.set(project,project)
      if(issue.status&&!jiraUi.statuses.has(issue.status)){jiraUi.statuses.add(issue.status);jiraUi.filters.status.add([{value:'status:'+issue.status,label:issue.status}])}
      jiraUi.filters.sprint.add((issue.sprints||[]).filter(s=>s.id||s.name).map(s=>({value:s.id?'id:'+s.id:'name:'+s.name,label:s.name+(s.id?' · #'+s.id:'')})))
    }
    renderJiraProjects();renderJiraTable();jid('next').disabled=!page.hasMore
  }catch(error){if(revision===jiraSearchRevision)jid('error').textContent=formatError(error)}finally{if(revision===jiraSearchRevision)jid('search-busy').classList.add('hidden')}
}
async function jiraStatus() {
  const status=await request('agentview.jiraStatus'),connected=Boolean(status.config)
  if(jiraUi.connectionId!==status.config?.id){jiraUi.connectionId=status.config?.id || null;jiraUi.selected.clear();jiraUi.rows=[];jiraUi.projects.clear();jiraUi.statuses.clear();jiraPage=null;jiraUi.metadataRevision++}
  jid('connected').classList.toggle('hidden',!connected);jid('config').open=!connected;jid('error').textContent=status.error || ''
  if(status.config)for(const key of ['url','browseUrl','transport','email','apiVersion','searchTool','issueTool'])jid(key).value=status.config[key] || ''
  return status
}
function initJira() {
  const saved=loadLocal('agentview.jiraFilters',{}),list=window.AgentViewJiraFilters.list
  jiraUi.columns=window.AgentViewJiraTable.normalizeColumns(loadLocal('agentview.jiraColumns',null));jiraUi.saved=loadLocal('agentview.jiraSavedViews',[])
  const changed=()=>{jid('saved-view').value='';updateJiraFilters();void jiraList()}
  jiraUi.filters={
    project:new ViewMultiFilter(jid('project-filter'),{label:'Projects',values:list(saved.projects || saved.project),allowAdd:true,onChange:changed}),
    status:new ViewMultiFilter(jid('status-filter'),{label:'Status',values:list(saved.statuses || saved.status),options:[{value:'todo',label:'To do'},{value:'progress',label:'In progress'},{value:'done',label:'Done'}],onChange:changed}),
    sprint:new ViewMultiFilter(jid('sprint-filter'),{label:'Sprints',values:list(saved.sprints || (saved.sprint==='specific'?(String(saved.sprintValue || '').trim()?'name:'+saved.sprintValue:[]):saved.sprint)).filter(v=>!['specific','name:','id:'].includes(v)),options:[{value:'open',label:'Active'},{value:'future',label:'Future / planned'},{value:'closed',label:'Closed'},{value:'none',label:'No sprint'}],onChange:changed})
  }
  jid('view-filter').value=saved.view || 'assigned';jid('custom-jql').checked=Boolean(saved.custom);if(saved.jql)jid('jql').value=saved.jql
  updateJiraFilters();renderJiraSavedViews();renderJiraColumns();renderJiraSelection()
  jid('view-filter').onchange=changed;jid('custom-jql').onchange=changed;jid('jql').onkeydown=e=>{if(e.key==='Enter'){updateJiraFilters();void jiraList()}}
  jid('add-sprint').onclick=()=>{const value=jid('sprint-value').value.trim();if(!value)return;const key=/^\d+$/.test(value)?'id:'+value:'name:'+value;jiraUi.filters.sprint.add([{value:key,label:value}]);jiraUi.filters.sprint.set([...jiraUi.filters.sprint.selected(),key]);jid('sprint-value').value='';changed()}
  jid('sprint-value').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();jid('add-sprint').click()}}
  jid('load-sprints').onclick=()=>void loadJiraSprints();jid('save-view').onclick=saveJiraView;jid('view-name').onkeydown=e=>{if(e.key==='Enter')saveJiraView()}
  jid('saved-view').onchange=()=>{const id=jid('saved-view').value,current=jiraFilters();let v=jiraUi.saved.find(v=>v.id===id);if(id==='builtin-active')v={projects:current.projects,view:'assigned',sprints:['open']};if(id==='builtin-backlog')v={projects:current.projects,view:'unassigned',statuses:['todo']};if(v)applyJiraView(v)}
  jid('delete-view').onclick=()=>{const id=jid('saved-view').value;jiraUi.saved=jiraUi.saved.filter(v=>v.id!==id);saveLocal('agentview.jiraSavedViews',jiraUi.saved);renderJiraSavedViews()}
  jid('import-selected').onclick=()=>void importSelectedJira();jid('clear-selected').onclick=()=>{jiraUi.selected.clear();renderJiraTable()}
  const transport=jid('transport'),auth=jid('auth'),fields=()=>{const rest=transport.value==='rest';if(rest)auth.value='token';auth.closest('label').classList.toggle('hidden',rest);jid('token').closest('label').classList.toggle('hidden',auth.value!=='token');jid('email').closest('label').classList.toggle('hidden',!rest)}
  transport.onchange=fields;auth.onchange=fields;fields()
  jid('modal').addEventListener('keydown',e=>{if(e.key==='Escape'){const open=jid('modal').querySelector('details.multi-filter[open]');if(open){open.open=false;e.stopPropagation()}else jid('close').click()}})
  document.getElementById('session-jira').onclick=async()=>{jid('modal').classList.remove('hidden');try{const status=await jiraStatus();fields();if(status.config){void loadJiraProjects();await jiraList()}}catch(error){jid('error').textContent=formatError(error)}}
  jid('close').onclick=()=>jid('modal').classList.add('hidden');jid('refresh').onclick=()=>void jiraList();jid('next').onclick=()=>void jiraList(true)
  jid('disconnect').onclick=async()=>{try{await request('agentview.jiraDisconnect');clearInterval(jiraAuthTimer);jid('auth-open').classList.add('hidden');await jiraStatus();++jiraSearchRevision;renderJiraTable()}catch(error){jid('error').textContent=formatError(error)}}
  jid('connect').onclick=async()=>{
    const button=jid('connect');button.disabled=true;const input={};for(const key of ['url','browseUrl','transport','email','apiVersion','searchTool','issueTool','auth','token'])input[key]=jid(key).value
    try {
      const result=await request('agentview.jiraConnect',input,120000);jid('token').value=''
      if(result.authorizationUrl) {
        const open=jid('auth-open');open.classList.remove('hidden');open.onclick=()=>void orca.shell.openExternal(result.authorizationUrl);clearInterval(jiraAuthTimer)
        jiraAuthTimer=setInterval(async()=>{try{const status=await request('agentview.jiraStatus');if(!status.pending){clearInterval(jiraAuthTimer);open.classList.add('hidden');await jiraStatus();if(!status.error){void loadJiraProjects();await jiraList();void syncJira()}}}catch{clearInterval(jiraAuthTimer)}},2000)
      }else{await jiraStatus();void loadJiraProjects();await jiraList();void syncJira()}
    }catch(error){jid('error').textContent=formatError(error)}finally{button.disabled=false;input.token='';jid('token').value=''}
  }
  void syncJira();jiraTimer=setInterval(()=>void syncJira(),60000)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void syncJira()});window.addEventListener('beforeunload',()=>{clearInterval(jiraTimer);clearInterval(jiraAuthTimer)})
}
function activeTicket() {return (state.store?.sessions || []).find(s => s.id === activeSessionId())?.ticket || null}
function ticketBadge(ticket) {
  if (!ticket) return ''
  const category = ['done','progress','todo'].includes(ticket.category) ? ticket.category : 'todo'
  const detail = ticket.error || 'Updated ' + new Date(ticket.syncedAt).toLocaleTimeString()
  return '<span class="ticket-status ' + category + (ticket.error ? ' stale' : '') + '" title="' + escapeAttr(detail) + '">' + escapeHtml(ticket.status) + (ticket.error ? ' · stale' : '') + '</span>'
}
function renderTicketContext() {
  const container = document.getElementById('ticket-context'), ticket = activeTicket()
  if (!container) return
  container.classList.toggle('hidden',!ticket)
  if (!ticket) {container.replaceChildren(); delete container.dataset.signature; return}
  const signature = JSON.stringify(ticket)
  if (container.dataset.signature === signature) return
  const open = container.querySelector('details')?.open || false
  container.dataset.signature = signature
  container.innerHTML = '<details' + (open ? ' open' : '') + '><summary>' + escapeHtml(ticket.key + ' · ' + ticket.summary) + '</summary><div class="ticket-description"></div><button type="button" class="btn ghost ticket-open">Open Jira</button></details>'
  container.querySelector('.ticket-description').textContent = ticket.description || ''
  const button = container.querySelector('.ticket-open'); button.disabled = !ticket.browseUrl
  button.onclick = () => void orca.shell.openExternal(ticket.browseUrl)
}
async function syncJira() {
  if (document.hidden || jiraBusy || state.sessionBusy) return
  jiraBusy = true
  try {
    const result = await request('agentview.jiraSync',{},120000)
    const tickets = new Map((result.store?.sessions || []).map(s => [s.id,s.ticket]))
    if (state.store) state.store.sessions = state.store.sessions.map(s => tickets.has(s.id) ? {...s,ticket:tickets.get(s.id)} : s)
    renderSessions()
  } catch { /* Keep the last successful ticket status. */ }
  finally {jiraBusy = false}
}
