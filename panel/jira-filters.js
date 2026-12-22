;(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.AgentViewJiraFilters=api})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const categories={todo:'To Do',progress:'In Progress',done:'Done'}
  const quote=value=>'"'+String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"'
  const list=value=>[...new Set((Array.isArray(value)?value:value?[value]:[]).map(v=>String(v).trim()).filter(Boolean))].slice(0,50)
  const or=clauses=>clauses.length>1?'('+clauses.join(' OR ')+')':clauses[0]
  function buildJql(filters={}) {
    const parts=[],view=filters.view || 'assigned',projects=list(filters.projects || filters.project).map(p=>p.slice(0,200))
    if(projects.length)parts.push(projects.length===1?'project = '+quote(projects[0]):'project IN ('+projects.map(quote).join(', ')+')')
    if(view==='assigned')parts.push('assignee = currentUser()');else if(view==='unassigned')parts.push('assignee IS EMPTY')
    const statuses=view==='backlog'?['todo']:list(filters.statuses || filters.status),statusClauses=[]
    for(const status of statuses) {if(categories[status])statusClauses.push('statusCategory = '+quote(categories[status]));else if(status.startsWith('status:'))statusClauses.push('status = '+quote(status.slice(7,207)))}
    if(statusClauses.length)parts.push(or(statusClauses))
    const sprintFunctions={open:'openSprints()',future:'futureSprints()',closed:'closedSprints()'},sprintClauses=[]
    for(const sprint of list(filters.sprints || filters.sprint)) {
      if(sprintFunctions[sprint])sprintClauses.push('sprint IN '+sprintFunctions[sprint])
      else if(sprint==='none')sprintClauses.push('sprint IS EMPTY')
      else if(sprint==='specific'||sprint.startsWith('id:')||sprint.startsWith('name:')) {
        const value=String(sprint==='specific'?filters.sprintValue || '':sprint.slice(sprint.indexOf(':')+1)).trim().slice(0,200)
        if(!value)throw new Error('Enter a sprint name or ID')
        sprintClauses.push('sprint = '+(/^\d+$/.test(value)?value:quote(value)))
      }
    }
    if(sprintClauses.length)parts.push(or(sprintClauses))
    return (parts.length?parts.join(' AND ')+' ':'')+'ORDER BY updated DESC'
  }
  return {buildJql,list}
})
