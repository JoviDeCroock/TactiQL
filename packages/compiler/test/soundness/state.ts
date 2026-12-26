/** State, refs, reducers and stores that hold data. Run by `soundness.test.ts`. */
import { parse } from 'graphql';
import { expect, it } from 'vitest';
import type { Suite } from './suite.ts';

export function state(suite: Suite): void {
  const { compile, errors, failures, flat } = suite;

  /**
   * Schema data kept in state or in a store (the owner's feedback of Dec 11, #4): one cause,
   * one diagnostic, at the place the query's data is handed to it, with the other places as
   * related locations and the recipe for the kind of holder. A row per form tried; a form
   * someone reports is one more row.
   */
  it.each([
    ['keptStoreEffect.tsx', '19:28', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 2],
    ['keptStoreReader.tsx', '6:44', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 0],
    ['keptStoreWhole.tsx', '13:18', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 2],
    ['keptStoreActions.tsx', '30:7', 'store-ids-or-rows', 'The store "useStore" keeps Todo data', 5],
  ] as const)('one diagnostic for schema data kept in state or a store: %s', (name, at, recipe, message, others) => {
    const diagnostics = failures(compile(name).diagnostics);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual([`${at} TACTIQL1001 ${recipe}`]);
    expect(diagnostics[0]!.message).toContain(message);
    expect(diagnostics[0]!.related?.filter((location) => location.message.startsWith('also here')).length ?? 0).toBe(
      others,
    );
  });

  it('follows state set and read in one component, and fetches what is read through it whatever its conditions', () => {
    for (const name of ['heldState.tsx', 'keptSelected.tsx', 'keptReorder.tsx'])
      expect([name, failures(compile(name).diagnostics)]).toEqual([name, []]);
    const { operations } = compile('heldState.tsx');
    const document = (name: string) =>
      operations.find((operation) => operation.name === `heldState_${name}Query`)!.document;
    // Set on a click: the read through it is fetched unconditionally, a read of the query itself under its condition.
    expect(document('Selected')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('Selected')).toContain('done @include(if: $show)');
    // The updater form reads `previous` as the state, and what it returns is the state.
    expect(document('Toggled')).toMatch(/\bdone\b(?! @include)/);
    // Lazily initialized, then set from an effect that lists the setter as a dependency.
    expect(document('First')).toContain('comments(first: 2)');
    // A list set from itself.
    expect(document('Reordered')).toMatch(/\btext\b/);
    // Pages appended from the component's own query.
    expect(document('Accumulated')).toMatch(/\bdone\b/);
  });

  it('follows a state that is an object: what it holds at first may be no data, and each member is what is put there', () => {
    const { operations, diagnostics } = compile('heldObjects.tsx');
    expect(
      failures(diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`),
    ).toEqual([]);
    const document = (name: string) =>
      flat(operations.find((operation) => operation.name === `heldObjects_${name}Query`)!.document);
    expect(document('HeldWizard')).toContain('author { __typename name }');
    expect(document('HeldWizard')).not.toContain('@include');
    expect(document('HeldEmpty')).toMatch(/\btext\b/);
    expect(document('HeldNull')).toMatch(/\bdone\b/);
    expect(document('HeldPicked')).toMatch(/\btags\b/);
    expect(document('HeldConst')).toContain('comments(first: 2)');
    expect(document('HeldFirst')).toMatch(/\btext\b/);
    expect(document('HeldReduced')).toMatch(/\btext\b/);
    // `setForm({ ...form, text })` puts a copy into the state and reads none of it: only what the form shows is fetched
    // (was every field of the todo, each comment among them).
    expect(document('HeldFormPage')).toContain('fragment heldObjects_HeldForm_todo on Todo { __typename text }');
  });

  it('refuses a state that is an object where a member holds data it cannot trace, at the member', () => {
    const { diagnostics } = compile('heldObjectsRefused.tsx');
    const said = failures(diagnostics)
      .filter((diagnostic) => diagnostic.message.includes('across renders (useState), and'))
      .map((diagnostic) => /, and (.*?) \(/.exec(diagnostic.message)?.[1]);
    expect(said.sort()).toEqual([
      '"modal" may be changed in place at heldObjectsRefused.tsx:31:30',
      '"setForm" is given at heldObjectsRefused.tsx:25:75',
      '"setModal" is given at heldObjectsRefused.tsx:14:72',
      '"setModal" is given at heldObjectsRefused.tsx:19:24',
      '"setModal" is given at heldObjectsRefused.tsx:8:78',
    ]);
  });

  it('fetches a read through state with the first part and under no condition, whatever the data it is set from is read for elsewhere', () => {
    const { operations, diagnostics } = compile('heldStateLater.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `heldStateLater_${name}Query`)!.document;
    /** The fields a response always has in its first part: no @defer on the way, no @include or @skip. */
    const always = (name: string): string[] => {
      const parsed = parse(document(name));
      const fragments = new Map(
        parsed.definitions.flatMap((definition) =>
          definition.kind === 'FragmentDefinition' ? [[definition.name.value, definition] as const] : [],
        ),
      );
      const operation = parsed.definitions.find((definition) => definition.kind === 'OperationDefinition')!;
      const out: string[] = [];
      const held = (directives: readonly { name: { value: string } }[] | undefined) =>
        !directives?.some((directive) => ['defer', 'include', 'skip'].includes(directive.name.value));
      const visit = (set: { selections: readonly any[] } | undefined, path: string[]): void => {
        for (const selection of set?.selections ?? []) {
          if (!held(selection.directives)) continue;
          if (selection.kind === 'Field') {
            out.push([...path, selection.name.value].join('.'));
            visit(selection.selectionSet, [...path, selection.name.value]);
          } else if (selection.kind === 'InlineFragment') visit(selection.selectionSet, path);
          else visit(fragments.get(selection.name.value)?.selectionSet, path);
        }
      };
      visit(operation.selectionSet, []);
      return out;
    };
    // The part's component reads done and the author too, and its note: the reads through the state are not left to the part.
    expect(document('FromPartObject')).toContain('@defer');
    expect(always('FromPartObject')).toEqual(expect.arrayContaining(['todo.done', 'todo.author.name']));
    // A list only the part reads otherwise: its body comes with the first part for the state.
    expect(always('FromPartList')).toEqual(expect.arrayContaining(['todo.comments.body']));
    // Set under one condition and read under another: fetched under neither; the query's own read keeps its condition.
    expect(always('UnderConditions')).toEqual(expect.arrayContaining(['todo.author.name']));
    expect(document('UnderConditions')).toContain('done @include(if: $show)');
    // State inside the part's own component: read where that component renders, in its part.
    expect(always('InsidePart')).not.toContain('todo.comments.author.name');
    expect(document('InsidePart')).toMatch(/fragment heldStateLater_Picked_todo on Todo \{[^]*author \{[^}]*name/);
  });

  it('refuses state set from outside the component or from data it cannot trace, saying which', () => {
    const diagnostics = failures(compile('heldStateRefused.tsx').diagnostics);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(['14:37 TACTIQL1001 keep-the-id', '23:57 TACTIQL1001 keep-the-id']);
    expect(diagnostics[0]!.message).toContain(
      '"setSelected" is handed on at heldStateRefused.tsx:14:37 (`setSelected`), where what it sets is out of sight',
    );
    expect(diagnostics[1]!.message).toContain(
      '"setSelected" is given at heldStateRefused.tsx:24:40 (`JSON.parse(text) as Todo`), which is not data of a query the compiler follows here',
    );
    expect(diagnostics[1]!.message).toContain('State is followed when this component is the only place it is set');
  });

  it('follows a ref set and read in one component, and fetches what is read through it whatever its conditions', () => {
    const { operations, diagnostics } = compile('keptRef.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `keptRef_${name}Query`)!.document;
    // Assigned on a click, read in a handler; the query's own read keeps its condition.
    expect(document('RefPicked')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('RefPicked')).toContain('done @include(if: $show)');
    // Made with the query's data and assigned in an effect; read under a condition, fetched under none.
    expect(document('RefLast')).toMatch(/comments\(first: 2\)(?! @include)/);
    expect(document('RefLast')).not.toContain('@include');
    // A list assigned from itself.
    expect(document('RefSeen')).toMatch(/\bdone\b/);
    // Filled when empty (`if (!latest.current) latest.current = ...`): the test reads the ref (was: refused as a change).
    expect(document('RefLazy')).toMatch(/author \{\s+__typename\s+name\s+\}/);
  });

  it('refuses a ref handed on, changed in place or given data it cannot trace, naming the shape that is followed', () => {
    const diagnostics = failures(compile('keptRefRefused.tsx').diagnostics).filter(
      (diagnostic) => diagnostic.code === 'TACTIQL1001',
    );
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.recipe}`)).toEqual([
      '22:85 readonly-ref',
      '31:38 keep-the-id',
      '38:26 readonly-ref',
      '12:13 keep-the-id',
    ]);
    expect(diagnostics[0]!.message).toContain(
      '"pushed.current" may be changed in place at keptRefRefused.tsx:22:65 (`pushed.current.push(todo)`)',
    );
    expect(diagnostics[0]!.message).toContain(
      'Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly Todo[]>([]), ' +
        'with pushed.current = [...pushed.current, todo], or keep the order as ids: useRef(todos.map((todo) => todo.id))',
    );
    expect(diagnostics[1]!.message).toContain(
      '"parsed.current" is given at keptRefRefused.tsx:32:47 (`JSON.parse(text) as Todo`), which is not data of a query the compiler follows here',
    );
    expect(diagnostics[2]!.message).toContain(
      '"aliased.current" may be changed in place at keptRefRefused.tsx:41:5 (`rows.push(todo)`), which the compiler does not follow',
    );
    expect(diagnostics[3]!.message).toContain(
      '"kept" is handed on at keptRefRefused.tsx:12:3 (`keepFirst(kept, todos)`), where what is assigned to "kept.current" is out of sight',
    );
    expect(diagnostics[3]!.message).toContain('A ref is followed when this component uses it only as "kept.current"');
  });

  it("follows a reducer's state set from what dispatch is given here, and fetches what is read through it whatever its conditions", () => {
    const { operations, diagnostics } = compile('keptReducer.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `keptReducer_${name}Query`)!.document;
    // A named reducer: a member set from the action, read under a condition, fetched under none; a list built from itself.
    expect(document('ReducerPicked')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('ReducerPicked')).not.toContain('@include');
    expect(document('ReducerPicked')).toMatch(/\bdone\b/);
    // A reducer written in place, whose state is the data.
    expect(document('ReducerInline')).toContain('comments(first: 2)');
    // Set back to a module's constant or returned as it was, and a copy of a list changed before it is returned: each read is fetched.
    expect(document('ReducerReset')).toMatch(/\btags\b/);
    expect(document('ReducerReset')).toContain('note(locale: "nl")');
  });

  it("refuses a reducer's state it cannot follow, naming why and the shape that is followed", () => {
    // (Lines 61 and 62, the init function and the reducer beside it: what React calls them with is said of each too.)
    const diagnostics = failures(compile('keptReducerRefused.tsx').diagnostics).filter(
      (diagnostic) => diagnostic.line < 61 || diagnostic.line > 62,
    );
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual([
      '42:56 TACTIQL1001 keep-the-id',
      '66:45 TACTIQL1001 keep-the-id',
      '18:44 TACTIQL1001 keep-the-id',
      '32:49 TACTIQL1001 keep-the-id',
      '56:58 TACTIQL1001 keep-the-id',
    ]);
    // Before, a first state holding data made the state that data alone, whatever the reducer returned: nothing was said.
    expect(diagnostics[0]!.message).toContain(
      'its reducer returns `JSON.parse(action.text) as Todo` at keptReducerRefused.tsx:37:20, which is not data of a query the compiler follows here',
    );
    expect(diagnostics[4]!.message).toContain(
      'its reducer may change the state in place at keptReducerRefused.tsx:50:3 (`list.push(action.todo)`), which the compiler does not follow (return a new state instead',
    );
    expect(diagnostics[1]!.message).toContain(
      '"useReducer" is given an init function at keptReducerRefused.tsx:66:52 (`pickFirst`), whose result the compiler does not follow',
    );
    expect(diagnostics[2]!.message).toContain(
      '"dispatch" is handed on at keptReducerRefused.tsx:18:44 (`dispatch`), where what it is given is out of sight (hand on a function that calls it instead',
    );
    expect(diagnostics[3]!.message).toContain(
      'its reducer "exportedReducer" is exported, and another module may call it with actions of its own',
    );
    expect(diagnostics[3]!.message).toContain(
      "A reducer's state is followed when its reducer is a function of this module handed to this useReducer alone",
    );
  });

  it("refuses a state, a reducer's state or a ref that any use may change in place, under any name, at the use", () => {
    // Before, each was silent: what the change puts in was not fetched (only a list from the first state or what dispatch is given).
    const { operations, diagnostics } = compile('keptReducerWrites.tsx');
    expect(
      failures(diagnostics).map((diagnostic) => {
        const [, at, text] = /in place at (\S+) \(`(.*?)`\)/.exec(diagnostic.message) ?? [];
        return `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${at ?? ''} ${text ?? ''}`.trim();
      }),
    ).toEqual([
      '68:30 TACTIQL1001 keptReducerWrites.tsx:69:30 (ref.current ?? []).push(other[0]!)',
      '75:32 TACTIQL1001 keptReducerWrites.tsx:76:30 ref.current.list.push(other[0]!)',
      // A name bound to a copy in one arm and to the value in the other (here what a ref holds), and the value handed to a tag function.
      '137:30 TACTIQL1001 keptReducerWrites.tsx:138:97 l.push(other[0]!)',
      '146:35 TACTIQL1001 keptReducerWrites.tsx:142:97 list.push(todo)',
      // The list the methods of an object of the state close over, filled by them (said by what fills it, too, below).
      '171:47 TACTIQL1001',
      // The reducer's parameter destructured, renamed, destructured in its body, handed to a function of this module, assigned into, behind `??`.
      '12:47 TACTIQL1001 keptReducerWrites.tsx:8:68 list.push(action.todo)',
      '20:47 TACTIQL1001 keptReducerWrites.tsx:16:82 s.list.push(action.todo)',
      '28:44 TACTIQL1001 keptReducerWrites.tsx:24:86 list.push(action.todo)',
      '37:46 TACTIQL1001 keptReducerWrites.tsx:32:44 list.push(todo)',
      '45:46 TACTIQL1001 keptReducerWrites.tsx:41:64 Object.assign(state, { picked: action.todo })',
      '53:48 TACTIQL1001 keptReducerWrites.tsx:49:66 (state.list ?? []).push(action.todo)',
      '61:44 TACTIQL1001 keptReducerWrites.tsx:62:30 s.list.push(other[0]!)',
      '82:44 TACTIQL1001 keptReducerWrites.tsx:84:30 list.push(other[0]!)',
      // useReducer's pair kept whole: dispatch is not followed, so what it is given is said where it is handed.
      '101:58 TACTIQL1007',
      // What dispatch is given changed in place by the reducer: it holds a list of the state.
      '109:46 TACTIQL1001 keptReducerWrites.tsx:105:64 action.list.push(action.todo)',
      // A copy in one arm (`? :`, `??`) and the value in the other, in the reducer and in the component: the name names the value.
      '118:45 TACTIQL1001 keptReducerWrites.tsx:114:127 l.push(action.todo)',
      '125:47 TACTIQL1001 keptReducerWrites.tsx:121:135 l.push(action.todo)',
      '131:44 TACTIQL1001 keptReducerWrites.tsx:132:76 l.push(other[0]!)',
      // A method of the project's own object named `get`, which puts into it: the reducer is not followed, so neither is dispatch.
      '159:59 TACTIQL1007',
      '167:106 TACTIQL1001',
      // A function of the module named as the language's `JSON.stringify`.
      '180:35 TACTIQL1001 keptReducerWrites.tsx:181:20 JSON.stringify(held, other[0])',
      // (The pushes of the methods that close over the list, at 152 and 164, and a list handed to the function that makes one.)
      '152:80 TACTIQL1007',
      '164:71 TACTIQL1007',
      '158:65 TACTIQL1007',
      '171:47 TACTIQL1001',
    ]);
    // A list of the module the reducer puts into and returns is followed as any list the code fills.
    const closed = operations.find((operation) => operation.name === 'keptReducerWrites_RwClosedOverQuery2')!.document;
    expect(closed).toMatch(/\btext\b/);
  });

  it('follows data put into a list in place where the list is made here, and refuses it where the list is given', () => {
    // Before, each picker selected nothing, and only the generic helper was said: what reads the list was not fetched.
    const { operations, diagnostics } = compile('fillsInPlace.tsx');
    const picked = (n: number) =>
      operations.find((operation) => operation.name === `fillsInPlace_FipPick${n}Query`)!.document;
    // Followed: a member list under another name, `fill` on a member and on a list, a function of the module given a list made here.
    for (const n of [2, 6, 7, 8, 11]) expect(picked(n)).toMatch(/\bname\b/);
    expect(
      failures(diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe ?? ''}`,
      ),
    ).toEqual([
      // (A generic helper given a list made here is said at the call too, though its puts are followed.)
      '33:53 TACTIQL1007 keep-in-caller',
      '52:54 TACTIQL1007 keep-in-caller',
      // Object.assign onto an object made before it.
      '43:73 TACTIQL1007 keep-the-id',
      // A prop pushed into, a member of the props unshifted into, a function of the module given a prop's list (at the call).
      '46:51 TACTIQL1007 add-where-made',
      '49:60 TACTIQL1007 add-where-made',
      '55:51 TACTIQL1007 add-where-made',
    ]);
    // Accepted: ids and strings put in.
    expect(operations.find((operation) => operation.name === 'fillsInPlace_FipIdsQuery')!.document).toMatch(/\btext\b/);
  });

  it('says data put where its type says nothing of what is read (any, unknown, object, a Map, Set or context of them), as for unknown', () => {
    // Before, only Record<string, unknown> (TACTIQL1013) and a member or parameter typed unknown (TACTIQL1096) were said;
    // another module (looseHolderReads.ts) reads fields of what is stored that nobody selects.
    const { diagnostics } = compile('looseHolderPuts.tsx');
    const at = (code: string) =>
      diagnostics
        .filter((diagnostic) => diagnostic.code === code)
        .map((diagnostic) => diagnostic.line)
        .sort((a, b) => a - b);
    // Map any/unknown/object, Set, WeakMap value, push/unshift/splice, new Map stored, member typed object/unknown, parameter object/unknown, global.
    expect(at('TACTIQL1096')).toEqual([6, 7, 10, 11, 12, 13, 14, 15, 16, 19, 20, 21, 22, 23]);
    expect(at('TACTIQL1013')).toEqual([8]);
    expect(at('TACTIQL1160')).toEqual([5, 17, 18]);
    expect(diagnostics.find((diagnostic) => diagnostic.line === 17)!.message).toContain('types value as unknown');
    expect(diagnostics.find((diagnostic) => diagnostic.line === 15)!.message).toContain('{ <field>: t.<field> }');
  });

  it('one diagnostic for each store of slices, middleware, setState, subscribe and getState', () => {
    const diagnostics = failures(compile('keptStoreMiddleware.tsx').diagnostics);
    expect(
      diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${/The store "(\w+)"/.exec(diagnostic.message)?.[1]}`,
      ),
    ).toEqual([
      '23:30 TACTIQL1001 useSliced',
      '12:109 TACTIQL1001 usePersisted',
      '13:115 TACTIQL1001 useSubscribed',
      '26:27 TACTIQL1001 useImmer',
    ]);
  });

  it('reports a class component that reads this.props once, naming class components (render, a method, destructured, a helper, a spread)', () => {
    const diagnostics = failures(compile('classComponents.tsx').diagnostics);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual([
      '8:17 TACTIQL1001 function-component',
      '18:12 TACTIQL1001 function-component',
      '34:23 TACTIQL1001 function-component',
    ]);
    expect(diagnostics[1]!.message).toContain('"TodoCard" is a class component');
    expect(diagnostics[1]!.message).toContain('function TodoCard({ todo }: { todo: Todo })');
    expect(diagnostics.map((diagnostic) => diagnostic.related?.length ?? 0)).toEqual([1, 2, 1]);
  });

  it("reports data typed by a library's mapped type over the project's (Readonly, Pick, Partial, Required, Omit) handed to a function that reads it", () => {
    // Readonly, Pick, Partial, Required and Omit were silent: the type is declared by the
    // library, whose types were not looked into. The others were reported already.
    expect(errors('readonlyPropsErrors.tsx')).toEqual([
      '16:10 TACTIQL1001',
      '38:17 TACTIQL1007',
      '43:17 TACTIQL1007',
      '48:17 TACTIQL1007',
      '53:17 TACTIQL1007',
      '53:34 TACTIQL1007',
      '53:52 TACTIQL1007',
      '53:69 TACTIQL1007',
      '53:86 TACTIQL1007',
      '53:102 TACTIQL1001',
      '53:129 TACTIQL1001',
      '53:144 TACTIQL1007',
    ]);
  });

  it('reports a function handed to a table that reads schema data once, naming what it reads, and compiles plain rows (feedback of Dec 11, #3)', () => {
    const diagnostics = failures(compile('tableColumns.tsx').diagnostics);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(['9:29 TACTIQL1001 plain-rows']);
    expect(diagnostics[0]!.message).toContain('The function handed to "helper.accessor" reads "author.name" of a Todo');
    // The plain row keeps the path where the function reads it (was `author: todo.author.name`, which a read of
    // `row.author.name` finds undefined; QA20a, C), and null where the author is null.
    expect(diagnostics[0]!.message).toContain(
      'const rows = todos.map((todo) => ({ id: todo.id, author: todo.author && { name: todo.author.name } }))',
    );
    // The columns handed to the table (14:51) are no second cause: the helper that made them is handed no data.
    expect(diagnostics[0]!.related ?? []).toEqual([]);
    // The column named by its key (`helper.accessor('text', ...)`, declared `K extends keyof T`) selects it (libraryColumn):
    // was a TACTIQL1013 for each column when the key walk met the table, before it opened the helper's call.
    expect(compile('tableColumns.tsx').operations[0]!.document.replace(/\s+/g, ' ')).toContain('{ __typename text }');
    const rows = compile('tableRows.tsx');
    expect(failures(rows.diagnostics)).toEqual([]);
    expect(rows.operations[0]!.document.replace(/\s+/g, ' ')).toContain('author { __typename name } id text }');
  });

  it('compiles the recipes for state and stores, fetching what they read', () => {
    const result = compile('keptFixed.tsx');
    expect(failures(result.diagnostics)).toEqual([]);
    const doc = (name: string) =>
      result.operations.find((operation) => operation.name === `keptFixed_${name}Query`)!.document.replace(/\s+/g, ' ');
    expect(doc('Selected')).toContain('{ __typename author { __typename name } id text }');
    expect(doc('Reorder')).toContain('{ __typename done id text }');
    expect(doc('RowLoader')).toContain('{ __typename id text }');
    expect(doc('Picked')).toContain('{ __typename author { __typename name } id }');
  });
}
