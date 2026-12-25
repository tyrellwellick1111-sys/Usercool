# Security Specification: Project Jarvis Cloud Firestore Rules

## 1. Data Invariants
1. Every document lives strictly under `/users/{userId}` where `userId == request.auth.uid` and `request.auth.token.email_verified == true`.
2. Every subcollection document requires an existing parent `/users/{userId}` document belonging to `request.auth.uid` (`ownerId == request.auth.uid` / `uid == request.auth.uid`).
3. No API keys, passcodes, `adminAuthHash`, `sessionToken`, or heavy base64 file blobs are ever stored in Firestore.
4. `ownerId`, `uid`, and `createdAt` are immutable after document creation.
5. `createdAt` and `updatedAt` are strictly validated against server time (`request.time`).
6. All document IDs match `^[a-zA-Z0-9_\-]+$` and are `<= 128` characters.
7. All strings and arrays have strict upper size bounds to prevent resource-poisoning / Denial-of-Wallet writes.
8. Default-deny catch-all (`match /{document=**} { allow read, write: if false; }`) rejects every undeclared collection including `/test/connection`.

## 2. "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)
1. **Unauthenticated read** on `/users/alice/memories/mem-1` (`request.auth == null`).
2. **Cross-user read** by `bob` on `/users/alice/notes/note-1`.
3. **Unverified email write** (`email_verified: false`) on `/users/alice/tasks/task-1`.
4. **Identity spoofing create** where `alice` writes `ownerId: "bob"` under `/users/alice/memories/mem-1`.
5. **Orphaned subcollection write** under `/users/alice/memories/mem-1` when `/users/alice` does not exist.
6. **Shadow/ghost field injection** on create with `{ ..., isAdmin: true }`.
7. **Immutable field hijack** on update attempting to change `ownerId` or `createdAt`.
8. **Client timestamp forgery** on create with `createdAt` != `request.time`.
9. **ID poisoning** creating `/users/alice/tasks/` + 200-char ID with invalid symbols (`$!@#`).
10. **String/value poisoning** setting `memory.content` to a >8,000-char string or non-string (`12345`).
11. **Array flooding** setting `memory.tags` to 25 strings (max 20) or first element non-string.
12. **Blanket list query** by `bob` attempting to list `/users/alice/sessions` without matching ownership.
