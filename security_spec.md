# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every `/exams/{examId}`, `/exams/{examId}/papers/{paperId}`, and `/templates/{templateId}` document MUST store `ownerId == request.auth.uid`, require `request.auth.token.email_verified == true`, and only allow its verified owner to read, list, create, update, or delete.
2. **Master Gate Relational Integrity**: A `/exams/{examId}/papers/{paperId}` document can only be created, read, updated, or deleted if the parent `/exams/{examId}` exists and belongs to `request.auth.uid`, and `paper.examId == examId`.
3. **Immutability & Temporal Integrity**: `ownerId`, `createdAt`, and `examId` (on papers) are immutable after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
4. **Anti-Update-Gap & Volumetric Bounds**: All writes validate exact allowed keys (`hasAll` + `hasOnly` on create; `affectedKeys().hasOnly(...)` on update), strict string `.size()` limits, valid ID regex `^[a-zA-Z0-9_\-]+$`, bounded arrays (`answerKeys.size() <= 50`), and no shadow fields.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read/write** on `/exams/exam-1` (`auth == null`).
2. **Unverified email spoofing**: Authenticated user with `email_verified: false` creating `/exams/exam-1`.
3. **Cross-user `ownerId` spoofing**: User B creating `/exams/exam-2` with `ownerId: "userA"`.
4. **Shadow/Ghost Field injection on create**: Creating `/exams/exam-1` with extra field `isAdmin: true`.
5. **Shadow/Ghost Field injection on update**: Updating `/exams/exam-1` with extra key `shadowFlag: 1`.
6. **ID Poisoning**: Creating `/exams/../../bad$id` or 200-char exam ID.
7. **Orphaned Paper Create**: Creating `/exams/nonexistent/papers/p1` without an existing parent exam owned by caller.
8. **Cross-tenant Paper Hijack**: User B writing `/exams/userA_exam/papers/p1` with `ownerId: "userB"`.
9. **Immutable Field Tampering**: Updating `createdAt` or `ownerId` on an existing `/exams/exam-1` or `examId` on a paper.
10. **Client-Forged Timestamp**: Setting `updatedAt` to a past timestamp instead of `request.time` (`serverTimestamp()`).
11. **Value Poisoning / Oversized String**: Setting `name` to a 500-char string or non-string boolean on update.
12. **Unbounded Array / Blanket List**: Sending 51+ `answerKeys` on `/exams/exam-1`, or querying `collection('exams')` without `where('ownerId', '==', uid)`.
