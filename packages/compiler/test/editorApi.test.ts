/** `EDITOR_API` names the compiler's calls for an editor: each is a function the package exports, each once. */
import { describe, expect, it } from 'vitest';
import * as compiler from '../src/index.ts';

describe('the editor API list', () => {
  it('names every call for an editor the package exports, each once, with its positions and what can cost a whole check', () => {
    const names = compiler.EDITOR_API.map((call) => call.name);
    expect(new Set(names).size).toBe(names.length);
    for (const call of compiler.EDITOR_API) {
      expect(typeof (compiler as Record<string, unknown>)[call.name], call.name).toBe('function');
      expect(
        call.shows && call.positions && call.wholeCheck && call.requests.cold && call.requests.held,
        call.name,
      ).toBeTruthy();
    }
    expect([...names].sort()).toEqual([
      'editCost',
      'hoverAt',
      'lensesIn',
      'listHintsIn',
      'readsAt',
      'resolveLens',
      'schemaAt',
    ]);
  });
});
