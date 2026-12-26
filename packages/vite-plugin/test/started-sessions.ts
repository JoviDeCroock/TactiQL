import { BuildSession } from '@tactiql/compiler';
import { vi } from 'vitest';

/** The sessions started since, until `vi.restoreAllMocks()`. */
export function startedSessions(): BuildSession[] {
  const sessions: BuildSession[] = [];
  const start = BuildSession.prototype.start;
  vi.spyOn(BuildSession.prototype, 'start').mockImplementation(function (
    this: BuildSession,
    ...args: Parameters<BuildSession['start']>
  ) {
    sessions.push(this);
    return start.apply(this, args);
  });
  return sessions;
}
