/** `EDITOR_API` names the compiler's calls for an editor: each is a function the package exports. */
import { describe, expect, it } from 'vitest';
import * as compiler from '../src/index.ts';

describe('the editor API list', () => {
  it('names every call for an editor the package exports, with its positions and what can cost a whole check', () => {
    for (const call of compiler.EDITOR_API) {
      expect(typeof (compiler as Record<string, unknown>)[call.name], call.name).toBe('function');
      expect(
        call.shows && call.positions && call.wholeCheck && call.requests.cold && call.requests.held,
        call.name,
      ).toBeTruthy();
    }
  });
});
