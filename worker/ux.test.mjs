import test from 'node:test'
import assert from 'node:assert/strict'
import picker from '../panel/workspace-picker.js'
import table from '../panel/jira-table-model.js'
const local={id:'same',hostId:'local',hostKind:'local',name:'Main',branch:'main',projectName:'AgentView',path:'/code/AgentView'}
const remote={...local,hostId:'runtime:office',hostKind:'runtime',hostLabel:'Office',branch:'feature',path:'/remote/AgentView'}
test('workspace picker groups projects under hosts and searches paths and branches',()=>{
  assert.notEqual(picker.key(local),picker.key(remote))
  const groups=picker.groups([remote,local]);assert.equal(groups[0].name,'This Mac');assert.equal(groups[1].name,'Office');assert.equal(groups[0].projects[0].name,'AgentView')
  assert.equal(picker.groups([remote,local],'feature')[0].projects[0].items[0].hostId,'runtime:office')
  assert.equal(picker.matches(remote,'/remote'),true)
})
test('session workspace beats last-used location and duplicate IDs respect host',()=>{
  const prefs={recentLocations:[{id:local.id,hostId:'local'}]}
  assert.equal(picker.preferred([local,remote],[{binding:{workspaceId:'same',hostId:'runtime:office'}}],prefs),picker.key(remote))
  assert.equal(picker.preferred([remote,local],[],prefs),picker.key(local))
  assert.equal(picker.preferred([remote,local],[],{recentLocations:[{id:'gone',hostId:'local'}]}),picker.key(local))
})
test('table pagination deduplicates rows, updates metadata and preserves other pages',()=>{
  const previous=[{key:'UX-1',status:'Open'},{key:'UX-2',status:'Done'}]
  const rows=table.mergeRows(previous,[{key:'UX-1',status:'Review'},{key:'UX-3'}],true)
  assert.deepEqual(rows.map(r=>r.key),['UX-1','UX-2','UX-3']);assert.equal(rows[0].status,'Review')
  assert.equal(table.mergeRows(previous,[{key:'UX-3'}],false).length,1)
  assert.deepEqual(table.normalizeColumns(['unknown','sprints','key']),['key','sprints'])
})
