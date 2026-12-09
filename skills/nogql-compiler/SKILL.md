---
name: nogql-compiler
description: Work on the NoGQL compiler itself when changing traced TypeScript reads, linked GraphQL selections, emitted source, or build invalidation.
---

# Change the NoGQL compiler

Start in the repository root with `pnpm install` and `pnpm build`. The app-facing CLI imports built workspace packages. Rebuild before using it to measure a source edit.

Follow the first representation that disagrees with a small source example:

- `packages/compiler/src/analyze.ts` records reads and fragments. Inspect the selection and provenance before changing formatting. Checker-specific behavior belongs behind `backend.ts`; the compiler tests exercise both TypeScript and tsrs.
- `link.ts` resolves spreads and specializes their arguments. A selected field's response key must agree with the property access the transformed module emits. For argument handling, exercise two callers that read one field with different arguments and check the values the compiled code returns.
- `compiler.ts` exposes the linked operation and transform. Distinguish the printed document, byte-for-byte sent document, and persisted document when changing formatting or hashing. For layout of the GraphQL document, start in `print.ts`. In the app package run `pnpm exec nogql transform src/Screen.tsx --stdout` on the module to compare rewritten accesses with the document. Inspect the manifest and the runtime request together for persisted changes.
- For watch-only regressions, inspect `build.ts` and the affected bundler adapter. A child edit can invalidate a parent's document even when the parent's source is identical. Exercise a rebuild in the same session, including a file newly contributing fields.

Run the smallest existing suite covering the changed behavior, e.g. `pnpm exec vitest run packages/compiler/test/soundness.test.ts` for passed arguments or `packages/unplugin/test/incremental.test.ts` with the same command for watch behavior. Then run `pnpm test` from the root. When public diagnostics or examples change, the CLI's snippet tests compile the examples and compare the documents they promise.
