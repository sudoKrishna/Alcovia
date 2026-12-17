export type Role = 'teen' | 'parent' | 'coach';
export type RecordValue = Record<string, unknown>;
export type DatasetName = 'students' | 'parents' | 'coaches' | 'roadmaps' | 'sessions' | 'progress_logs' | 'faqs' | 'meta';
export type Data = Record<DatasetName, unknown>;
export type Caller = { caller_id: string; role: Role };
export type Action = RecordValue & { action: string; caller_id: string; role: Role; timestamp: string };
