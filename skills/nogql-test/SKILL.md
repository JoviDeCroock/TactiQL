---
name: nogql-test
description: Write NoGQL component, screen, or server-query tests using generated fixtures and inspect which operations a user interaction sends.
---

# Test the reads a screen makes

Run `pnpm exec nogql print --fixture ComponentName` in the app. If multiple modules export that name, add its source path. Start with the printed fixture so the test supplies fields selected through children and callbacks.

- **Component receiving data.** Use `mock<Todo>({ ... })` from `@nogql/runtime/testing` for a schema prop. A field with arguments can answer by its source name. The helper supplies the alias-aware shape the compiled component reads.
- **Screen starting queries.** Pass the generated testing module's `mockClient(fixture)` to the framework's urql Provider. Mount the screen under its normal loading boundary. Give changing list queries and mutations the same backing test data when the interaction should affect both answers.
- **Server function.** Give its API factory `connect(mockClient(fixture))`. Use a fresh client per test so cache state and the request log belong to that case.

Run Vitest with the same NoGQL Vite plugin as the app and development documents available. Check what the user sees. When request behavior is part of the contract, attach `const log = requestLog(client)` from `@nogql/runtime/testing` before mounting or acting. Wait for the interaction to settle and inspect entries with `entry.outcome === 'network'` to count completed network responses. To count attempts including failures, observe the transport itself. Handwritten transport aliases tie the test to compiler output.

`pnpm exec nogql agents testing` has the request assertions and asynchronous fixture patterns. In this checkout, see `examples/todos/test/TodoPage.test.tsx` for a screen and `examples/next/test/actions.test.tsx` for a server action.
