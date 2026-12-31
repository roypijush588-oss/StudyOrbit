# StudyOrbit Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership**: Every document under `/users/{userId}` and its subcollections belongs solely to `request.auth.uid == userId`, with `ownerId == request.auth.uid` enforced on every read, list, create, and update.
2. **Email Verification for Writes**: All client write operations (`create`, `update`, `delete`) require `request.auth.token.email_verified == true`.
3. **Parent Anchor (Master Gate)**: Subcollection writes require the parent `/users/{userId}` profile document to exist.
4. **PII Isolation**: User email is stored exclusively in `/users/{userId}/private/account`, readable only by its verified owner.
5. **Immutable Identity & Timestamps**: `ownerId` and `createdAt` cannot change after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create/update. Focus session logs are immutable after creation (create or delete only).
6. **Strict Schema & Boundaries**: Every document enforces `hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update, explicit type checks, regex validation on IDs/dates/times, and `.size()` caps on every string, map, and list.
7. **Schedule Exception Separation**: `scheduleExceptions/{dateISO}` requires a valid `YYYY-MM-DD` document ID matching `data.date`, preventing invalid dates from polluting or overwriting recurring `routineTemplates/{dayKey}`.

## 2. "Dirty Dozen" Adversarial Payloads (Expected: `PERMISSION_DENIED`)
1. **Cross-user read**: User `alice` reads `/users/bob/tasks/t1`.
2. **Cross-user write / identity spoof**: User `alice` creates `/users/bob/tasks/t1` with `ownerId: 'bob'`.
3. **Mismatched `ownerId` field**: User `alice` creates `/users/alice/tasks/t1` with `ownerId: 'bob'`.
4. **Unverified email write**: Signed-in user with `email_verified: false` creates `/users/alice/tasks/t1`.
5. **Shadow field injection on create**: Creating `/users/alice/tasks/t1` with an extra field `isAdmin: true`.
6. **Shadow field injection on update**: Updating `/users/alice/tasks/t1` changing `ownerId` or adding `extra: 'x'`.
7. **Timestamp spoofing**: Creating `/users/alice/tasks/t1` with a client timestamp `createdAt` != `request.time`.
8. **ID poisoning**: Creating `/users/alice/tasks/` with a 200-character or punctuation-filled document ID.
9. **String/list overflow**: Creating `/users/alice/routineTemplates/friday` with `slots.size() == 31` or `title.size() == 500`.
10. **Session mutation**: Updating an immutable `/users/alice/sessions/s1` document after logging.
11. **PII leak**: User `alice` reads `/users/bob/private/account`.
12. **Invalid exception date**: Creating `/users/alice/scheduleExceptions/not-a-date` or mismatching `docId != incoming().date`.
