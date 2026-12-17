import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root=mkdtempSync(join(tmpdir(),'alcovia-test-'));
const fixtures:Record<string,unknown>={
  students:[{id:'ST001',name:'Ada',parent_ids:['P001'],coach_id:'C001'}, {id:'ST002',name:'Ben',parent_ids:['P002'],coach_id:'C001'}],
  parents:[{id:'P001',student_ids:['ST001']},{id:'P002',student_ids:['ST002']}],
  coaches:[{id:'C001',student_ids:['ST001','ST002']}],
  roadmaps:[{student_id:'ST001',goals:[{name:'Code',status:'in_progress'}]},{student_id:'ST002',goals:[{name:'Music',status:'done'}]}],
  sessions:[{id:'S001',student_id:'ST001',datetime:'2026-12-20T10:00:00+05:30',duration_minutes:60,notes:'coach private'},{id:'S002',student_id:'ST002',datetime:'2026-12-20T12:00:00+05:30',duration_minutes:60}],
  progress_logs:[{id:'L1',student_id:'ST001',date:'2026-12-10',text:'Good'},{id:'L2',student_id:'ST002',date:'2026-12-11',text:'Private'}],
  faqs:[{question:'How do I contact support?',answer:'Use the help desk.'}],
  meta:{now:'2026-12-17T12:00:00+05:30'}
};
for(const [k,v] of Object.entries(fixtures))writeFileSync(join(root,`${k}.json`),JSON.stringify(v));
process.env.DATA_DIR=root;process.env.STATE_DIR=join(root,'.state');process.env.ACTION_LOG=join(root,'actions_log.jsonl');process.env.NODE_ENV='test';
const {makeServer}=await import('../src/server.ts');
let server:ReturnType<typeof makeServer>;
let base='';
before(async()=>{server=makeServer();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('No port');base=`http://127.0.0.1:${address.port}`;});
after(async()=>{await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));rmSync(root,{recursive:true,force:true});});
const call=async(name:string,caller_id:string,role:string,args:unknown)=>{
 const r=await fetch(`${base}/tools/${name}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({caller_id,role,args})});return r.json() as Promise<any>;
};
const reset=async()=>fetch(base+'/reset',{method:'POST'});

test('GET /tools advertises eight tools with schemas',async()=>{const data=await (await fetch(base+'/tools')).json() as any[];assert.equal(data.length,8);assert.ok(data.every(t=>t.name&&t.description&&t.input_schema));});
test('unknown identity and cross-family reads are forbidden',async()=>{await reset();assert.equal((await call('get_roadmap','P999','parent',{student_id:'ST001'})).error.code,'forbidden');assert.equal((await call('get_roadmap','P001','parent',{student_id:'ST002'})).error.code,'forbidden');});
test('parents only list linked students and not internal notes',async()=>{await reset();const students=await call('list_students','P001','parent',{});assert.equal(students.data.students.length,1);const sessions=await call('list_sessions','P001','parent',{student_id:'ST001'});assert.equal(sessions.data.sessions.length,1);assert.equal(sessions.data.sessions[0].notes,undefined);});
test('teen only sees own roadmap and cannot reschedule',async()=>{await reset();assert.equal((await call('get_roadmap','ST001','teen',{student_id:'ST002'})).error.code,'forbidden');assert.equal((await call('reschedule_session','ST001','teen',{session_id:'S001',new_datetime:'2026-12-21T10:00:00+05:30'})).error.code,'forbidden');});
test('invalid arguments and inverted ranges are rejected',async()=>{await reset();assert.equal((await call('list_sessions','P001','parent',{student_id:'ST001',status:'yesterday'})).error.code,'invalid_request');assert.equal((await call('get_progress','P001','parent',{student_id:'ST001',from:'2026-12-15',to:'2026-12-01'})).error.code,'invalid_request');});
test('rescheduling checks shared-coach conflicts and future time',async()=>{await reset();assert.equal((await call('reschedule_session','P001','parent',{session_id:'S001',new_datetime:'2026-12-20T12:30:00+05:30'})).error.code,'invalid_request');assert.equal((await call('reschedule_session','P001','parent',{session_id:'S001',new_datetime:'2026-12-10T09:00:00+05:30'})).error.code,'invalid_request');});
test('successful action is persisted and reset restores fixtures',async()=>{await reset();const ok=await call('reschedule_session','P001','parent',{session_id:'S001',new_datetime:'2026-12-21T10:00:00+05:30'});assert.equal(ok.ok,true,JSON.stringify(ok));const later=await call('list_sessions','P001','parent',{student_id:'ST001'});assert.equal(later.data.sessions[0].datetime,'2026-12-21T10:00:00+05:30');assert.equal(readFileSync(join(root,'actions_log.jsonl'),'utf8').trim().split('\n').length,1);await reset();const restored=await call('list_sessions','P001','parent',{student_id:'ST001'});assert.equal(restored.data.sessions[0].datetime,'2026-12-20T10:00:00+05:30');assert.equal(readFileSync(join(root,'actions_log.jsonl'),'utf8'),'');});
test('escalation and feedback are access controlled and logged',async()=>{await reset();assert.equal((await call('log_feedback','P001','parent',{student_id:'ST002',text:'No'})).error.code,'forbidden');assert.equal((await call('log_feedback','P001','parent',{student_id:'ST001',text:'Please help'})).ok,true);assert.equal((await call('escalate_to_coach','P001','parent',{student_id:'ST001',reason:'Blocked',summary:'Needs mentor'})).ok,true);assert.equal(readFileSync(join(root,'actions_log.jsonl'),'utf8').trim().split('\n').length,2);});
test('FAQ search does not guess and progress is student scoped',async()=>{await reset();const faqs=await call('search_faqs','P001','parent',{query:'contact support'});assert.equal(faqs.data.faqs.length,1);assert.equal((await call('search_faqs','P001','parent',{query:'quantum flying car'})).data.faqs.length,0);assert.equal((await call('get_progress','P001','parent',{student_id:'ST001'})).data.progress.length,1);});
