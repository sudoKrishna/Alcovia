import { randomUUID } from 'node:crypto';
import { accessibleStudents, authorize, asId, field, normalize, studentFor, studentId, ids } from './access.ts';
import { appendAction, now, table, updateTable } from './data.ts';
import { fail } from './errors.ts';
import type { Caller, RecordValue } from './types.ts';

const schemas = {
  list_students: {optional:['name'],required:[]},
  get_roadmap: {optional:[],required:['student_id']},
  list_sessions: {optional:['status'],required:['student_id']},
  get_progress: {optional:['from','to'],required:['student_id']},
  search_faqs: {optional:[],required:['query']},
  reschedule_session: {optional:[],required:['session_id','new_datetime']},
  escalate_to_coach: {optional:[],required:['student_id','reason','summary']},
  log_feedback: {optional:[],required:['student_id','text']}
} as const;
export type ToolName = keyof typeof schemas;
const descriptions: Record<ToolName,string> = {
  list_students:'List only students associated with the signed-in caller. Use when the user asks which students they can manage, or to resolve a name before a student-specific call. Optional case-insensitive name filter; do not infer an ID from a partial or ambiguous name.',
  get_roadmap:'Return the authorized student’s roadmap, goals and milestone statuses. Requires the exact student_id. Do not use this for a different student or guess missing milestones.',
  list_sessions:'Return sessions for one authorized student. status=upcoming means scheduled at or after the dataset’s meta.now; past means earlier. Omit status for all. Rescheduled times are reflected in future calls. Private session notes are omitted for non-coaches.',
  get_progress:'Return dated progress logs for an authorized student. Optional inclusive from and to dates (YYYY-MM-DD); do not fabricate progress or silently substitute another student.',
  search_faqs:'Search public program FAQ answers by topical terms. Use for general policy/program questions, not private student-specific details. Returns only sufficiently relevant, valid FAQ answers; an empty result does not establish a policy.',
  reschedule_session:'Request a safe reschedule of an authorized upcoming session. Supply exact session_id and an ISO 8601 new_datetime WITH timezone. Refuses past/cancelled sessions, past target times, conflicts, or ambiguous/incomplete scheduling data. A successful request updates later session results and appends an audit entry; no notifications are sent.',
  escalate_to_coach:'Create a task for the assigned coach about an authorized student. Requires a specific reason and summary. Does not send any message. Refuses students without a confirmed assigned coach; logs the action.',
  log_feedback:'Record caller-supplied feedback/complaint for an authorized student. Requires exact student_id and nonempty text. Does not send a notification. Appends to the action log.'
};
const shapes:Record<ToolName,RecordValue>={
  list_students:{type:'object',properties:{name:{type:'string',description:'Optional student name substring'}},additionalProperties:false},
  get_roadmap:{type:'object',properties:{student_id:{type:'string'}},required:['student_id'],additionalProperties:false},
  list_sessions:{type:'object',properties:{student_id:{type:'string'},status:{type:'string',enum:['upcoming','past']}},required:['student_id'],additionalProperties:false},
  get_progress:{type:'object',properties:{student_id:{type:'string'},from:{type:'string',format:'date'},to:{type:'string',format:'date'}},required:['student_id'],additionalProperties:false},
  search_faqs:{type:'object',properties:{query:{type:'string',minLength:1}},required:['query'],additionalProperties:false},
  reschedule_session:{type:'object',properties:{session_id:{type:'string'},new_datetime:{type:'string',format:'date-time',description:'ISO 8601 date-time including Z or timezone offset'}},required:['session_id','new_datetime'],additionalProperties:false},
  escalate_to_coach:{type:'object',properties:{student_id:{type:'string'},reason:{type:'string',minLength:1},summary:{type:'string',minLength:1}},required:['student_id','reason','summary'],additionalProperties:false},
  log_feedback:{type:'object',properties:{student_id:{type:'string'},text:{type:'string',minLength:1}},required:['student_id','text'],additionalProperties:false}
};
export function discoverTools(){return (Object.keys(schemas) as ToolName[]).map(name=>({name,description:descriptions[name],parameters:shapes[name],input_schema:shapes[name]}));}
function studentRef(row:RecordValue):string {return asId(field(row,'student_id','studentId'));}
function sessionId(row:RecordValue):string{return asId(field(row,'session_id','id'));}
function sessionAt(row:RecordValue):string {
  const v=field(row,'datetime','scheduled_at','start_time','start_datetime','date_time','scheduled_datetime');
  return typeof v==='string'?v:'';
}
function timestamp(s:string):number {return Date.parse(s);}
function sessionDate(row:RecordValue):number {
  let v=sessionAt(row);
  if(!v && typeof row.date==='string' && typeof row.time==='string') v=`${row.date}T${row.time}`;
  return timestamp(v);
}
function isCancelled(row:RecordValue):boolean {return ['cancelled','canceled','completed','no_show'].includes(normalize(field(row,'status')));}
function isUpcoming(row:RecordValue):boolean {return !isCancelled(row) && Number.isFinite(sessionDate(row)) && sessionDate(row)>=timestamp(now());}
function scrubStudent(row:RecordValue):RecordValue {
  const copy={...row};
  for(const k of ['parent_email','parent_phone','coach_email','coach_phone','internal_notes','private_notes','contact_details','address']) delete copy[k];
  return copy;
}
function scrubSession(row:RecordValue, role: Caller['role']):RecordValue {
  const copy={...row};
  if(role!=='coach') for(const k of ['notes','mentor_notes','coach_notes','internal_notes','private_notes','feedback_private']) delete copy[k];
  return copy;
}
function scrubRoadmap(row:RecordValue):RecordValue {
  const copy={...row};
  for(const k of ['internal_notes','private_notes','coach_only_notes']) delete copy[k];
  return copy;
}
const articles = (value:unknown):RecordValue[] => Array.isArray(value)?value.filter(x=>x && typeof x==='object') as RecordValue[]:[];
function summarize(source:RecordValue, exclude: string[]):RecordValue {
  const copy={...source};for(const k of exclude)delete copy[k];return copy;
}
function durationMinutes(row:RecordValue):number {
  const explicit=Number(field(row,'duration_minutes','duration_mins','duration'));
  if(Number.isFinite(explicit) && explicit>0) return explicit;
  const end=field(row,'end_datetime','end_time','ends_at');
  if(typeof end==='string' && Number.isFinite(timestamp(end)) && Number.isFinite(sessionDate(row))) return (timestamp(end)-sessionDate(row))/60000;
  return NaN;
}
function assignedCoach(student:RecordValue):string {
  const found=ids(field(student,'coach_id','assigned_coach_id','coach_ids','coaches'));
  if(found.length===1) return found[0];
  const reverse=table('coaches').filter(c=>ids(field(c,'student_ids','students','assigned_students')).includes(studentId(student)));
  return reverse.length===1?asId(field(reverse[0],'coach_id','id')):'';
}
function actionBase(caller:Caller,action:string):RecordValue {return {action,caller_id:caller.caller_id,role:caller.role,timestamp:now()};}
function perform(name:ToolName,caller:Caller,args:RecordValue):unknown {
 switch(name) {
  case 'list_students': {
    const query=normalize(args.name);
    return {students:accessibleStudents(caller).filter(s=>!query || normalize(field(s,'name','full_name','student_name')).includes(query)).map(scrubStudent)};
  }
  case 'get_roadmap': {
    const student_id=String(args.student_id);
    authorize(caller,student_id);
    const matches=table('roadmaps').filter(r=>studentRef(r)===student_id);
    if(matches.length===0) fail('not_found','No roadmap found for this student.');
    if(matches.length>1) fail('needs_clarification','Multiple roadmaps found; cannot choose safely.');
    return {roadmap:scrubRoadmap(matches[0])};
  }
  case 'list_sessions': {
    const student_id=String(args.student_id);authorize(caller,student_id);
    const own=table('sessions').filter(s=>studentRef(s)===student_id);
    const relevant=args.status==='upcoming'?own.filter(isUpcoming):args.status==='past'?own.filter(s=>Number.isFinite(sessionDate(s)) && sessionDate(s)<timestamp(now())):own;
    relevant.sort((a,b)=>(sessionDate(a)||0)-(sessionDate(b)||0));
    return {sessions:relevant.map(s=>scrubSession(s,caller.role))};
  }
  case 'get_progress': {
    const student_id=String(args.student_id);authorize(caller,student_id);
    if(args.from && args.to && String(args.from)>String(args.to)) fail('invalid_request','from must be on or before to');
    return {progress:table('progress_logs').filter(r=>{
      if(studentRef(r)!==student_id)return false;
      const date=String(field(r,'date','created_at','timestamp','logged_at')??'').slice(0,10);
      return !!date && (!args.from || date>=args.from) && (!args.to || date<=args.to);
    }).map(r=>summarize(r,caller.role==='coach'?[]:['internal_notes','private_notes','coach_notes']))};
  }
  case 'search_faqs': {
    const q=normalize(args.query);
    const tokens=[...new Set(q.split(/[^\p{L}\p{N}]+/u).filter(s=>s.length>2 && !new Set(['the','what','when','where','how','can','are','with','for','does','about','please','tell','and']).has(s)))];
    if(tokens.length===0) fail('needs_clarification','Please provide a more specific FAQ topic.');
    const matches=table('faqs').filter(f=>{
      const hay=normalize([field(f,'question','title'),field(f,'answer','content'),f.tags].join(' '));
      return tokens.every(t=>hay.includes(t)) || (tokens.length>1 && tokens.filter(t=>hay.includes(t)).length/tokens.length>=0.75);
    });
    return {faqs:matches};
  }
  case 'reschedule_session': {
    const session_id=String(args.session_id),new_datetime=String(args.new_datetime);
    const all=table('sessions');const session=all.find(s=>sessionId(s)===session_id);
    if(!session) fail('not_found','Session not found.');
    const sid=studentRef(session);if(!sid) fail('needs_clarification','Session has no associated student.');
    const student=authorize(caller,sid);
    if(caller.role==='teen') fail('forbidden','Teens cannot reschedule sessions directly.');
    if(caller.role==='coach' && assignedCoach(student)!==caller.caller_id) fail('forbidden','Only the assigned coach can reschedule.');
    const old=sessionDate(session),target=timestamp(new_datetime),clock=timestamp(now());
    const state=normalize(field(session,'status'));
    if(isCancelled(session)||(state && !['scheduled','upcoming','confirmed','rescheduled'].includes(state))||!Number.isFinite(old)||old<=clock) fail('invalid_request','Only valid upcoming scheduled sessions can be moved.');
    if(!Number.isFinite(target)||target<=clock) fail('invalid_request','new_datetime must be in the future.');
    if(target===old) fail('invalid_request','Session already has that start time.');
    const length=durationMinutes(session);
    if(!Number.isFinite(length)||length<=0) fail('needs_clarification','Session duration missing; cannot verify scheduling conflicts safely.');
    const coach=assignedCoach(student);
    if(!coach) fail('needs_clarification','Assigned coach is ambiguous or missing.');
    for(const other of all){
      if(sessionId(other)===session_id||isCancelled(other))continue;
      const otherSid=studentRef(other),otherStudent=studentFor(otherSid);
      const sameStudent=otherSid===sid;
      const sameCoach=otherStudent && assignedCoach(otherStudent)===coach;
      if(!sameStudent&&!sameCoach)continue;
      const start=sessionDate(other),mins=durationMinutes(other);
      if(!Number.isFinite(start)||!Number.isFinite(mins)) fail('needs_clarification','Cannot rule out conflict with a session that has incomplete scheduling information.');
      if(target<start+mins*60000 && start<target+length*60000) fail('invalid_request','New time overlaps another session for this student or coach.');
    }
    // Preserve the source dataset's original start-field name.
    const key=['datetime','scheduled_at','start_time','start_datetime','date_time','scheduled_datetime'].find(k=>typeof session[k]==='string');
    if(!key) fail('needs_clarification','Cannot safely determine where session start time is stored.');
    const edited={...session,[key]:new_datetime};
    const endKey=['end_datetime','end_time','ends_at'].find(k=>typeof session[k]==='string');
    if(endKey) edited[endKey]=new Date(target+length*60000).toISOString();
    const next=all.map(s=>sessionId(s)===session_id?edited:s);
    updateTable('sessions',next);
    appendAction({...actionBase(caller,'reschedule_session'),session_id,student_id:sid,old_datetime:sessionAt(session),new_datetime} as any);
    return {session:scrubSession(edited,caller.role)};
  }
  case 'escalate_to_coach': {
    const student_id=String(args.student_id);const student=authorize(caller,student_id);
    const coach_id=assignedCoach(student);
    if(!coach_id || !table('coaches').some(c=>asId(field(c,'coach_id','id'))===coach_id)) fail('needs_clarification','An assigned coach could not be confirmed.');
    const task={id:randomUUID(),student_id,coach_id,reason:String(args.reason),summary:String(args.summary),status:'open',created_at:now()};
    appendAction({...actionBase(caller,'escalate_to_coach'),...task} as any);
    return {task};
  }
  case 'log_feedback': {
    const student_id=String(args.student_id);authorize(caller,student_id);
    const feedback={id:randomUUID(),student_id,text:String(args.text),created_at:now()};
    appendAction({...actionBase(caller,'log_feedback'),...feedback} as any);
    return {feedback};
  }
 }
}
export function invokeTool(name:string,caller:Caller,rawArgs:unknown):unknown {
  if(!(name in schemas)) fail('not_found','Unknown tool.');
  if(!rawArgs || typeof rawArgs!=='object' || Array.isArray(rawArgs))fail('invalid_request','args must be an object');
  const args=rawArgs as RecordValue;
  const schema=schemas[name as ToolName];
  const allowed=[...schema.optional,...schema.required] as string[];
  for(const key of Object.keys(args))if(!allowed.includes(key))fail('invalid_request',`Unknown argument: ${key}`);
  for(const key of schema.required)if(typeof args[key]!=='string'||!String(args[key]).trim())fail('invalid_request',`Missing or invalid argument: ${key}`);
  for(const key of allowed)if(args[key]!==undefined && (typeof args[key]!=='string'||!String(args[key]).trim()))fail('invalid_request',`Invalid argument: ${key}`);
  if(name==='list_sessions' && args.status!==undefined && !['upcoming','past'].includes(String(args.status)))fail('invalid_request','status must be upcoming or past');
  for(const key of ['from','to']) if(args[key]!==undefined){
    const s=String(args[key]);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)fail('invalid_request',`${key} must be a valid YYYY-MM-DD date`);
  }
  if(name==='reschedule_session'){
    const s=String(args.new_datetime);
    if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(s)||!Number.isFinite(Date.parse(s)))fail('invalid_request','new_datetime must be an ISO 8601 date-time with explicit timezone');
  }
  return perform(name as ToolName,caller,args);
}
