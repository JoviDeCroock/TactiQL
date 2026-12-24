/**
 * The files and directories the end-to-end test (`next.test.ts`, by `next/fixtures.ts`) writes
 * into the app and removes: its fixture routes and the routes tests add. A run removes them as it
 * starts, as it ends, and on Ctrl-C; one stopped without a chance to (kill -9, a sleep) leaves
 * them until the next run. The app's own tests compile without them (`tsconfig.unit.json`), and
 * git ignores them (`.gitignore`): test/unit.test.ts checks both against this list.
 */
export const GENERATED = ['src/app/e2e', 'src/app/added', 'src/app/island', 'src/app/unchecked', 'src/app/layout.cc.tsx', 'src/app/graphql/route.cc.ts'];
