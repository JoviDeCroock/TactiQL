/** What the tests that edit files under a polling watcher rely on (`watching.ts`). */
import { pbkdf2 } from 'node:crypto';
import { mkdtempSync, rmSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { firstLook, POLL } from './watching.ts';

it(
  "an edit after a polling watcher's first look is reported, also when the thread pool was busy",
  { timeout: compileLimit(2) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'tactiql-watching-'));
    const files = Array.from({ length: 5 }, (_, at) => join(root, `file${at}.ts`));
    const reported = new Set<string>();
    try {
      for (const file of files) writeFileSync(file, 'before');
      for (let job = 0; job < 8; job++) pbkdf2('a', 'b', 200_000, 64, 'sha512', () => {});
      for (const file of files) watchFile(file, { interval: POLL }, () => reported.add(file));
      await firstLook(files);
      for (const file of files) writeFileSync(file, 'after it');
      await lookUntil(
        () => reported.size,
        (size) => size === files.length,
        { timeout: 10_000, every: 50 },
      );
      expect([...reported].sort()).toEqual(files);
    } finally {
      for (const file of files) unwatchFile(file);
      rmSync(root, { recursive: true, force: true });
    }
  },
);
