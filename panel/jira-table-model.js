;(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.AgentViewJiraTable=api})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const columns = {key:'Key',summary:'Summary',status:'Status',assignee:'Assignee',sprints:'Sprint',project:'Project',priority:'Priority',updated:'Updated'}
  function normalizeColumns(value) {
    const selected=Array.isArray(value)?value:['key','summary','status','assignee']
    return ['key',...Object.keys(columns).filter(k=>k!=='key'&&selected.includes(k))]
  }
  function mergeRows(previous,incoming,append) {
    const rows=new Map((append?previous:[]).map(r=>[r.key,r]));for(const row of incoming)rows.set(row.key,row);return [...rows.values()]
  }
  return {columns,normalizeColumns,mergeRows}
})
