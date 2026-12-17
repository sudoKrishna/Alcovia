import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fail } from './errors.ts';
import type { Action, Data, DatasetName, RecordValue } from './types.ts';

const NAMES: DatasetName[] = ['students','parents','coaches','roadmaps','sessions','progress_logs','faqs','meta'];
export const ROOT = resolve(process.env.DATA_DIR ?? join(process.cwd(), 'data'));
const STATE = resolve(process.env.STATE_DIR ?? join(process.cwd(), '.state'));
const ACTIONS = resolve(process.env.ACTION_LOG ?? join(process.cwd(), 'actions_log.jsonl'));
let snapshot: Data | null = null;
const clone = <T>(value:T): T => structuredClone(value);
function atomicWrite(path: string, data: unknown) {
  mkdirSync(dirname(path), {recursive:true});
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, path);
}
function loadOriginal(): Data {
  const result = {} as Data;
  for (const name of NAMES) {
    const path = join(ROOT, `${name}.json`);
    if (!existsSync(path)) fail('invalid_request', `Required fixture missing: data/${name}.json`);
    try { result[name] = JSON.parse(readFileSync(path, 'utf8')); }
    catch { fail('invalid_request', `Cannot parse data/${name}.json`); }
  }
  return result;
}
export function reset() {
  snapshot = loadOriginal();
  mkdirSync(STATE, {recursive:true});
  for (const name of NAMES) {
    const path = join(STATE, `${name}.json`);
    if (existsSync(path)) rmSync(path);
  }
  writeFileSync(ACTIONS, '');
}
export function getData(): Data {
  if (!snapshot) {
    snapshot = loadOriginal();
    for (const name of NAMES) {
      const path = join(STATE, `${name}.json`);
      if (existsSync(path)) {
        try { snapshot[name] = JSON.parse(readFileSync(path,'utf8')); }
        catch { fail('invalid_request', `Corrupted persisted state: ${name}`); }
      }
    }
  }
  return snapshot;
}
export function rows(value: unknown, keys: string[] = []): RecordValue[] {
  if (Array.isArray(value)) return value.filter((v): v is RecordValue => !!v && typeof v === 'object' && !Array.isArray(v));
  if (value && typeof value === 'object') {
    const obj = value as RecordValue;
    for (const key of keys) if (Array.isArray(obj[key])) return rows(obj[key]);
    // Object keyed by resource ID: only treat as collection when values are objects.
    if (Object.values(obj).every(v => v && typeof v === 'object' && !Array.isArray(v))) {
      return Object.entries(obj).map(([id, row]) => ({id,...(row as RecordValue)}));
    }
  }
  return [];
}
export function table(name: DatasetName): RecordValue[] {return rows(getData()[name], [name,'items','data','entries','logs','records']);}
export function now(): string {
  const meta = getData().meta as RecordValue;
  const value = meta.now ?? meta.current_datetime ?? meta.current_time ?? (meta.data && (meta.data as RecordValue).now);
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('invalid_request','meta.json must provide a valid "now" timestamp');
  return value;
}
export function updateTable(name: DatasetName, next: RecordValue[]) {
  const original = getData()[name];
  let updated: unknown = next;
  if (original && !Array.isArray(original) && typeof original === 'object') {
    const copy = clone(original as RecordValue);
    const key = [name,'items','data','entries','logs','records'].find(k => Array.isArray(copy[k]));
    if (key) {copy[key] = next; updated = copy;}
    else if (Object.values(copy).every(v => v && typeof v === 'object' && !Array.isArray(v))) {
      updated = Object.fromEntries(next.map((item,i)=>[String(item.id ?? i), item]));
    }
  }
  atomicWrite(join(STATE, `${name}.json`), updated);
  getData()[name] = updated;
}
export function appendAction(action: Action) {
  mkdirSync(dirname(ACTIONS), {recursive:true});
  appendFileSync(ACTIONS,JSON.stringify(action)+'\n');
}
export function actionLog(): Action[] {
  if (!existsSync(ACTIONS)) return [];
  return readFileSync(ACTIONS,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
}
