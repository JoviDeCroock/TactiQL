---
name: tactiql-test
description: Write TactiQL component, screen, or server-query tests using generated fixtures and inspect which operations a user interaction sends.
---

# Test the reads a screen makes

Run `npx --no -- tactiql print --fixture ComponentName` in the app. If multiple modules export that name, add its source path. Start with the printed fixture so the test supplies fields selected through children and callbacks.

- **Component receiving data.** Use `mock<Todo>({ ... })`, with the prop's own schema type, from `@tactiql/runtime/testing` for a schema prop. A field with arguments can answer by its source name. The helper supplies the alias-aware shape the compiled component reads.
- **Screen starting queries.** Pass the generated testing module's `mockClient(fixture)` to the framework's urql Provider. Mount the screen under its normal loading boundary. Give changing list queries and mutations the same backing test data when the interaction should affect both answers.
- **Server function.** Give its API factory `connect(mockClient(fixture))`. Use a fresh client per test so cache state and the request log belong to that case.

Run Vitest with the same TactiQL Vite plugin as the app in a development build. Check what the user sees. When request behavior is part of the contract, attach `const log = requestLog(client)` from `@tactiql/runtime/testing` before mounting or acting. Wait for the interaction to settle and inspect entries with `entry.outcome === 'network'` to count operations answered by the network. To count attempts including failures, observe the transport itself. Handwritten transport aliases tie the test to compiler output.

`npx --no -- tactiql agents testing` has the request assertions and asynchronous fixture patterns. If Vitest has a separate config, register the TactiQL plugin there too. Run the new test using the app’s normal test command.
