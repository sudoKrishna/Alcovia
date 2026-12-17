import { table } from './data.ts';
import { fail } from './errors.ts';
import type { Caller, RecordValue } from './types.ts';

export const field = (row: RecordValue, ...keys:string[]): unknown => keys.map(k=>row[k]).find(v=>v!==undefined && v!==null);
export const asId = (v: unknown): string => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
export const normalize = (s:unknown):string=>String(s??'').trim().toLocaleLowerCase('en');
export function ids(v:unknown):string[] {
  if (v===null || v===undefined) return [];
  if (Array.isArray(v)) return v.flatMap(ids);
  if (typeof v==='string' || typeof v==='number') return [String(v)];
  if (typeof v==='object') {
    const row = v as RecordValue;
    const id = field(row,'student_id','parent_id','coach_id','id');
    return id === undefined ? [] : ids(id);
  }
  return [];
}
export function studentId(row:RecordValue):string {return asId(field(row,'student_id','id'));}
export function studentFor(id:string):RecordValue|undefined {return table('students').find(s=>studentId(s)===id);}
function ownRecord(caller:Caller):RecordValue|undefined {
  if(caller.role==='teen') return studentFor(caller.caller_id);
  const name = caller.role==='parent'?'parents':'coaches';
  return table(name).find(row=>asId(field(row,`${caller.role}_id`,'id'))===caller.caller_id);
}
function linked(caller:Caller, student:RecordValue):boolean {
  const id=studentId(student);
  if(caller.role==='teen') return id===caller.caller_id;
  const own=ownRecord(caller);
  if (!own) return false;
  const ownLinks=ids(field(own,'student_ids','students','assigned_students','children','linked_students'));
  const studentLinks=caller.role==='parent'
    ? ids(field(student,'parent_ids','parents','parent_id','guardian_ids'))
    : ids(field(student,'coach_ids','coaches','coach_id','assigned_coach_id'));
  // Require positive link evidence; never widen access from missing relationship fields.
  if (ownLinks.length && studentLinks.length) return ownLinks.includes(id) && studentLinks.includes(caller.caller_id);
  return ownLinks.includes(id) || studentLinks.includes(caller.caller_id);
}
export function accessibleStudents(caller:Caller):RecordValue[] {
  if(!ownRecord(caller)) return [];
  return table('students').filter(s=>linked(caller,s));
}
export function authorize(caller:Caller,id:string):RecordValue {
  if(!id) fail('invalid_request','student_id is required');
  // Deliberately do not distinguish inaccessible from nonexistent students.
  const student=accessibleStudents(caller).find(s=>studentId(s)===id);
  if(!student) fail('forbidden','You cannot access this student.');
  return student;
}
