# Alcovia Tools (TypeScript)

A no-model HTTP tool layer for teens, parents, and assigned coaches. Node 22+ required.

## Run

Place the **original nine JSON files** in `data/` (they are not included in the initially empty GitHub repository). Then:

```bash
npm install
npm start
```

Runs on `http://localhost:3000` (`PORT` configurable). `GET /tools` lists model-facing tool schemas; `POST /tools/<name>` accepts `{ "caller_id": "P007", "role": "parent", "args": { ... } }`; `POST /reset` reloads the original fixtures and clears `actions_log.jsonl`. `npm test` runs the included tests. `DATA_DIR`, `STATE_DIR`, and `ACTION_LOG` may override paths for testing. Data changes persist in `.state/` and actions in `actions_log.jsonl`.

## Data findings and decisions

**Fixture-dependent findings are pending.** The linked repository was empty when this implementation was written, so `sample_calls.json` and the real data quirks were not available. Do not claim sample-response compatibility until these are reviewed. This implementation supports arrays, common collection wrappers and ID-keyed JSON records; it does not rewrite original files.

- **Privacy:** every student-scoped tool checks the identity-to-student relationship in code. Unknown identities get no access. Student data is never resolved by a fuzzy name. Coaches only access assigned students; private notes and internal contact fields are stripped from most non-coach responses. No trust is placed in assistant instructions.
- **Dates:** all time checks use `meta.json` `now`, never the system clock. Date ranges are inclusive. Rescheduling requires a future ISO timestamp with timezone, a known duration, no collision for either the student or coach, and a currently upcoming session. Insufficient scheduling data returns `needs_clarification`.
- **Actions:** append-only audit entries, with schedule updates persisted for later requests. Escalations create tasks only, and feedback creates records only. Neither sends anything. `/reset` discards mutations. Action identifiers are UUIDs; timestamps come from `meta.now`.
- **Conservative choices:** teens cannot directly reschedule; parents and the assigned coach can. FAQ searches require strong keyword overlap and may return an empty list instead of guessing. Unknown/missing facts fail closed. Authentication is assumed to be performed by the calling application exactly as specified in the take-home, **not** by arbitrary public clients posting an identity. `/reset` is a test-only endpoint and must be protected or removed in production.
