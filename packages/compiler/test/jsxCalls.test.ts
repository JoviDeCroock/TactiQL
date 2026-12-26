/**
 * The soundness harness's JSX (`jsxToCalls`): it converts exactly the JSX the TypeScript parser sees, whatever the
 * comments, strings, template literals, regular expressions and JSX text around it hold, and copies the rest as written.
 * An oracle that hung on a comment, or skipped code after an apostrophe, could make a wrong program look sound.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { closeJsxParser, isJsx, jsxToCalls, withTsx } from './jsxCalls.ts';
import { SyntaxKind, type Node, type SourceFile } from 'typescript/ast';

afterAll(closeJsxParser);

/** Every JSX element and fragment the parser sees, nested ones too. */
const jsxCount = (source: string): number =>
  withTsx(source, (file) => {
    let count = 0;
    const visit = (node: Node): void => {
      if (isJsx(node)) count++;
      node.forEachChild(visit);
    };
    file.forEachChild(visit);
    return count;
  });

/** The text of `source` outside the outermost nodes `target` picks, each of those as one mark. */
const outside = (source: string, target: (node: Node, file: SourceFile) => boolean): string =>
  withTsx(source, (file) => {
    let out = '';
    let at = 0;
    const visit = (node: Node): void => {
      if (target(node, file)) {
        out += `${source.slice(at, node.getStart(file))}\u0000`;
        at = node.end;
      } else node.forEachChild(visit);
    };
    file.forEachChild(visit);
    return out + source.slice(at);
  });

/** What the converted code builds: `$h` as a plain tree. */
const tree = (code: string, scope: Record<string, unknown> = {}): unknown => {
  const $h = (type: unknown, props: Record<string, unknown>, ...children: unknown[]) => {
    const kids = typeof props.children === 'function' ? (props.children as () => unknown[])() : children;
    const { children: _, ...rest } = props;
    return {
      type: typeof type === 'string' ? type : ((type as { name?: string }).name ?? String(type)),
      props: rest,
      children: kids,
    };
  };
  function Later() {}
  function $Fragment() {}
  const names = Object.keys(scope);
  return new Function('$h', 'Later', '$Fragment', ...names, `${code}\nreturn out;`)(
    $h,
    Later,
    $Fragment,
    ...names.map((name) => scope[name]),
  );
};

// Each program: JSX next to everything that once fooled the hand-written scanner.
const programs: Record<string, string> = {
  docComment:
    '/**\n * Render it, <Later> shows the rest, then <b>bold</b>.\n */\nconst out = <Later pending={<i>wait</i>}><b>{todo.text}</b></Later>;',
  apostropheInBlockComment: "/* it's here */ const out = <b>{todo.text}</b>; /* don't */ const after = <i />;",
  apostropheInLineComment: "// it's here, <b>not jsx</b>\nconst out = <b>{todo.text}</b>;",
  strings:
    'const s = \'<b>{x}</b>\'; const d = "it\'s <Later>"; const out = <b title="it\'s" data-x=\'say "hi"\'>{s + d}</b>;',
  template: "const t = `<Later> ${'<b>'} it's`; const out = <b>{`${todo.text}, <i>`}{`${<i>{todo.done}</i>}`}</b>;",
  regex: "const r = /<b>'[{}]/g; const out = <b>{r.source}{/x</.test('x<') ? <i /> : null}</b>;",
  jsxText: 'const out = <p>it\'s "quoted", (a, b) // not a comment /* nor this */ ? : &amp; done</p>;',
  comparisons: "const n = 1; const out = <b>{n < 2 && <i>{n > 0 ? 'yes' : 'no'}</i>}</b>;",
  emptyExpressions: "const out = <b>{/* it's a comment, <Later> */}{todo.text}{}</b>;",
  nested: "const out = <><b {...{ id: 'x' }} on>{[1, 2].map((n) => <i key={n}>{n}</i>)}</b>text</>;",
};

describe('jsxToCalls', () => {
  for (const [name, source] of Object.entries(programs)) {
    it(`converts exactly the JSX the parser sees: ${name}`, () => {
      const code = jsxToCalls(source);
      // As many calls as elements and fragments, and no JSX left.
      expect(code.split('$h(').length - 1).toBe(jsxCount(source));
      expect(jsxCount(code)).toBe(0);
      // What is not JSX is copied as written: the program outside its outermost JSX is the code outside its outermost calls.
      const call = (node: Node, file: SourceFile) =>
        node.kind === SyntaxKind.CallExpression && code.startsWith('$h(', node.getStart(file));
      expect(outside(code, call)).toBe(outside(source, isJsx));
    });
  }

  it('reads the code after a comment that holds an apostrophe or a tag', () => {
    expect(tree(jsxToCalls(programs.docComment!), { todo: { text: 'a' } })).toEqual({
      type: 'Later',
      props: { pending: { type: 'i', props: {}, children: ['wait'] } },
      children: [{ type: 'b', props: {}, children: ['a'] }],
    });
    const code = jsxToCalls(programs.apostropheInBlockComment!);
    expect(code).toContain("/* it's here */ const out = $h(");
    expect(code).toContain('/* don\'t */ const after = $h("i"');
  });

  it('keeps strings, templates, regular expressions and JSX text as they are', () => {
    expect(tree(jsxToCalls(programs.strings!))).toEqual({
      type: 'b',
      props: { title: "it's", 'data-x': 'say "hi"' },
      children: ["<b>{x}</b>it's <Later>"],
    });
    expect(tree(jsxToCalls(programs.template!), { todo: { text: 't', done: true } })).toEqual({
      type: 'b',
      props: {},
      children: ['t, <i>', '[object Object]'],
    });
    expect(tree(jsxToCalls(programs.regex!))).toEqual({
      type: 'b',
      props: {},
      children: ["<b>'[{}]", { type: 'i', props: {}, children: [] }],
    });
    expect(tree(jsxToCalls(programs.jsxText!))).toEqual({
      type: 'p',
      props: {},
      children: ['it\'s "quoted", (a, b) // not a comment /* nor this */ ? : &amp; done'],
    });
    expect(tree(jsxToCalls(programs.comparisons!))).toEqual({
      type: 'b',
      props: {},
      children: [{ type: 'i', props: {}, children: ['yes'] }],
    });
    expect(tree(jsxToCalls(programs.emptyExpressions!), { todo: { text: 'a' } })).toEqual({
      type: 'b',
      props: {},
      children: ['a'],
    });
    expect(tree(jsxToCalls(programs.nested!))).toEqual({
      type: '$Fragment',
      props: {},
      children: [
        {
          type: 'b',
          props: { id: 'x', on: true },
          children: [
            [
              { type: 'i', props: { key: 1 }, children: [1] },
              { type: 'i', props: { key: 2 }, children: [2] },
            ],
          ],
        },
        'text',
      ],
    });
  });
});
