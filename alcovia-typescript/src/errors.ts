export type ErrorCode = 'forbidden' | 'not_found' | 'invalid_request' | 'needs_clarification';
export class ToolError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code=code; }
}
export const fail = (code: ErrorCode, message: string): never => { throw new ToolError(code, message); };
