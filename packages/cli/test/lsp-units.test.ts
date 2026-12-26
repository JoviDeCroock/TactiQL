/**
 * The language server's parts that need no checker: positions in UTF-16 against the exact text
 * (CRLF, a lone CR, an emoji), changes applied as an editor sends them, offsets moved to a newer
 * text, which stage replaces what, the protocol's framing, and what the server takes before and
 * around initialize.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Connection, type Message } from '../src/lsp/jsonrpc.ts';
import type { Document, ProjectHost } from '../src/lsp/project.ts';
import { Project } from '../src/lsp/project.ts';
import { PublishedFiles } from '../src/lsp/published.ts';
import type { LspDiagnostic } from '../src/lsp/protocol.ts';
import type { JobResult, WireDiagnostic } from '../src/lsp/wire.ts';
import { serve } from '../src/lsp/server.ts';
import { added, kindOf, keyOf, merged, type Kind } from '../src/lsp/stages.ts';
import { applyChanges, editBetween, LineIndex, moveOffset, touches, touchesLines } from '../src/lsp/text.ts';
import type { Diagnostic } from '@tactiql/compiler';

describe('positions', () => {
  it('counts lines ended by \\n, \\r\\n and \\r, and characters in UTF-16 code units', () => {
    const text = 'a\r\nb🎉c\rd\ne';
    const index = new LineIndex(text);
    expect(index.position(text.indexOf('b'))).toEqual({ line: 1, character: 0 });
    // The emoji is two code units.
    expect(index.position(text.indexOf('c'))).toEqual({ line: 1, character: 3 });
    expect(index.position(text.indexOf('d'))).toEqual({ line: 2, character: 0 });
    expect(index.position(text.indexOf('e'))).toEqual({ line: 3, character: 0 });
    expect(index.position(text.length + 5)).toEqual({ line: 3, character: 1 });
    for (let offset = 0; offset <= text.length; offset++) {
      // Inside a \r\n is no position of its own.
      if (text[offset - 1] === '\r' && text[offset] === '\n') continue;
      expect(index.offset(index.position(offset))).toBe(offset);
    }
    // A character past the end of its line is the end of the line, before its ending.
    expect(index.offset({ line: 0, character: 9 })).toBe(1);
    expect(index.offset({ line: 9, character: 0 })).toBe(text.length);
    expect(index.range(text.indexOf('🎉'), text.indexOf('c'))).toEqual({
      start: { line: 1, character: 1 },
      end: { line: 1, character: 3 },
    });
  });

  it('applies changes in order, each against the text the one before made', () => {
    const text = 'const a = 1;\r\n// 🎉\r\nconst b = 2;\r\n';
    const { text: out, edits } = applyChanges(text, [
      { range: { start: { line: 1, character: 3 }, end: { line: 1, character: 5 } }, text: 'party' },
      { range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } }, text: '' },
      { range: { start: { line: 1, character: 6 }, end: { line: 1, character: 7 } }, text: 'c' },
    ]);
    expect(out).toBe('// party\r\nconst c = 2;\r\n');
    // Each change's edit, in the text before it.
    expect(edits).toEqual([
      { start: 17, end: 19, length: 5, text: 'party' },
      { start: 0, end: 14, length: 0, text: '' },
      { start: 16, end: 17, length: 1, text: 'c' },
    ]);
    expect(applyChanges(out, [{ text: 'whole' }]).text).toBe('whole');
  });

  it('moves offsets through an edit: before and after it they keep their place, inside it they go to its ends', () => {
    const before = 'one two three';
    const after = 'one 2 three';
    const edit = editBetween(before, after)!;
    expect(edit).toEqual({ start: 4, end: 7, length: 1, text: '2' });
    expect(moveOffset(2, edit, 'start')).toBe(2);
    expect(moveOffset(before.indexOf('three'), edit, 'start')).toBe(after.indexOf('three'));
    expect(moveOffset(before.indexOf('wo'), edit, 'start')).toBe(4);
    expect(moveOffset(before.indexOf('wo'), edit, 'end')).toBe(5);
    expect(editBetween(before, before)).toBeUndefined();
    // A line inserted above: everything after it moves down by its length.
    expect(moveOffset(4, editBetween('x = 1;\n', '// new\nx = 1;\n')!, 'start')).toBe(11);
    // Typed right after a range: its end stays, its start does not move either; typed right before it: both move.
    const typed = { start: 5, end: 5, length: 2, text: 'xx' };
    expect([moveOffset(2, typed, 'start'), moveOffset(5, typed, 'end')]).toEqual([2, 5]);
    expect([moveOffset(5, typed, 'start'), moveOffset(9, typed, 'end')]).toEqual([7, 11]);
  });

  it('says whether an edit changes the text of a range: typing at either end of it does not', () => {
    // The range [4, 8).
    expect(touches({ start: 4, end: 4, length: 1, text: 'x' }, 4, 8)).toBe(false);
    expect(touches({ start: 8, end: 8, length: 1, text: 'x' }, 4, 8)).toBe(false);
    expect(touches({ start: 6, end: 6, length: 1, text: 'x' }, 4, 8)).toBe(true);
    expect(touches({ start: 7, end: 9, length: 0, text: '' }, 4, 8)).toBe(true);
    expect(touches({ start: 2, end: 4, length: 3, text: 'xxx' }, 4, 8)).toBe(false);
    expect(touches({ start: 8, end: 10, length: 0, text: '' }, 4, 8)).toBe(false);
    expect(touches({ start: 0, end: 12, length: 0, text: '' }, 4, 8)).toBe(true);
    // A change of the whole text touches only the part it differs in.
    expect(touches(editBetween('x = todo.author;', 'x = todo.author; y')!, 4, 15)).toBe(false);
    expect(touches(editBetween('x = todo.author;', 'x = todo .author;')!, 4, 15)).toBe(true);
  });

  it('says whether an edit is on the lines of a range: next to it on its line, or at either end of them', () => {
    const text = 'a = 1;\r\n<Avatar user={user} />\nb = 2;';
    const start = text.indexOf('Avatar');
    const end = start + 'Avatar'.length;
    const at = (offset: number) => ({ start: offset, end: offset, length: 1, text: 'x' });
    expect(touchesLines(at(text.indexOf(' />')), text, start, end)).toBe(true);
    expect(touchesLines(at(text.indexOf('<')), text, start, end)).toBe(true);
    expect(touchesLines(at(text.indexOf('\nb')), text, start, end)).toBe(true);
    expect(touchesLines(at(text.indexOf('1')), text, start, end)).toBe(false);
    expect(touchesLines(at(text.indexOf('b')), text, start, end)).toBe(false);
  });
});

describe('stages', () => {
  const diagnostic = (code: string, start: number): Diagnostic => ({
    severity: 'error',
    code,
    message: code,
    file: '/p/a.ts',
    start,
    end: start + 1,
    line: 1,
    column: start + 1,
  });
  const entry = (kind: Kind, code: string) => ({ kind, code });

  it('replace only the kinds each stage knows', () => {
    const previous = [entry('module', 'M'), entry('file', 'F'), entry('project', 'P')];
    const next = [entry('module', 'M2'), entry('file', 'F2'), entry('project', 'P2')];
    expect(merged(previous, next, 'module').map((each) => each.code)).toEqual(['F', 'P', 'M2']);
    expect(merged(previous, next, 'file').map((each) => each.code)).toEqual(['P', 'M2', 'F2']);
    expect(merged(previous, next, 'full').map((each) => each.code)).toEqual(['M2', 'F2', 'P2']);
    // A stage that found nothing clears what it knows, and only that.
    expect(merged(previous, [], 'module').map((each) => each.code)).toEqual(['F', 'P']);
    // One the whole check alone found, that a file stage now finds too: once, as the file stage has it.
    const code = (each: { code: string }) => each.code;
    expect(merged([entry('project', 'X'), entry('file', 'F')], [entry('file', 'X')], 'file', code)).toEqual([
      entry('file', 'X'),
    ]);
    // In a file the stage did not check: added, nothing cleared, nothing twice.
    expect(
      added([entry('project', 'P'), entry('file', 'F')], [entry('file', 'F'), entry('file', 'G')], code).map(code),
    ).toEqual(['P', 'F', 'G']);
  });

  it("tell a module's own diagnostic from one a check of its module finds, and from one only the whole check finds", () => {
    const own = diagnostic('TACTIQL1002', 3);
    const linked = diagnostic('TACTIQL1011', 3);
    const keys = new Set([keyOf(own)]);
    expect(kindOf(own, keys, undefined)).toBe('module');
    expect(kindOf(own, keys, new Set())).toBe('module');
    // Found by a file stage: what it found.
    expect(kindOf(linked, keys, undefined)).toBe('file');
    // Found by the whole check: what a check of its module alone finds, or not.
    expect(kindOf(linked, keys, new Set([keyOf(linked)]))).toBe('file');
    expect(kindOf(linked, keys, new Set())).toBe('project');
    expect(kindOf(diagnostic('TACTIQL1137', 3), keys, new Set([keyOf(linked)]))).toBe('project');
  });
});

describe('the publisher', () => {
  it('places a related location in the text of the document checked now: another URI of the file, of other text, moves it there, or drops it where that text differs inside it (QA19 finding 3)', () => {
    const owner = '/qa/Item.tsx';
    const caller = '/qa/Caller.tsx';
    const item = '<Avatar user={todo.author} />\n';
    const text = 'export const call = () => user.avatar;\n';
    const aliased = `// text inserted above\n${text}`;
    const start = text.indexOf('user.avatar');
    const end = start + 'user.avatar'.length;
    const at = item.indexOf('Avatar');
    const wire: WireDiagnostic = {
      kind: 'file',
      diagnostic: {
        severity: 'error',
        file: owner,
        code: 'TACTIQL1135',
        start: at,
        end: at + 6,
        line: 1,
        column: at + 1,
        message: 'A read',
        related: [{ file: caller, start, end, line: 1, column: start + 1, message: 'Caller' }],
      } as Diagnostic,
      range: new LineIndex(item).range(at, at + 6),
      related: [{ file: caller, range: new LineIndex(text).range(start, end), message: 'Caller' }],
      edits: [],
      texts: {},
    } as unknown as WireDiagnostic;
    const documents = new Map<string, Document>([
      [owner, { uri: pathToFileURL(owner).href, path: owner, version: 1, text: item, overlaid: false }],
      [caller, { uri: pathToFileURL(caller).href, path: caller, version: 1, text, overlaid: false }],
    ]);
    const opened = new Map([...documents].map(([path, document]) => [path, new Map([[document.uri, document]])]));
    const sent: { uri: string; diagnostics: LspDiagnostic[] }[] = [];
    const host = {
      uriOf: (path: string) => pathToFileURL(path).href,
      publish: (uri: string, _version: number | undefined, diagnostics: LspDiagnostic[]) =>
        sent.push({ uri, diagnostics }),
    } as unknown as ProjectHost;
    const files = new PublishedFiles(host, documents, opened, (said) => said);
    const job = (stage: JobResult['stage'], covered: string[], diagnostics: WireDiagnostic[]): JobResult => ({
      type: 'result',
      stage,
      generation: 1,
      covered,
      outside: [],
      scope: [owner, caller],
      projectChanged: false,
      diagnostics,
      ms: 0,
    });
    files.publish(job('file', [caller, owner], [wire]));

    // A second URI of Caller.tsx, whose buffer has a line more, becomes the one checked.
    const alias: Document = { uri: 'file:///qa/Alias.tsx', path: caller, version: 1, text: aliased, overlaid: true };
    opened.get(caller)!.set(alias.uri, alias);
    documents.set(caller, alias);
    files.activated(alias, text);
    // A module stage of Item.tsx: what it cannot know (the file stage's diagnostic) is published again.
    files.publish(job('module', [owner], []));
    const [diagnostic] = sent.filter((each) => each.uri === pathToFileURL(owner).href).at(-1)!.diagnostics;
    const shift = aliased.indexOf('user.avatar');
    expect(diagnostic!.relatedInformation).toEqual([
      {
        location: { uri: alias.uri, range: new LineIndex(aliased).range(shift, shift + 'user.avatar'.length) },
        message: 'Caller',
      },
    ]);

    // A third URI of the same text: nothing moves (the location is named by the URI checked now).
    const same: Document = { uri: 'file:///qa/Same.tsx', path: caller, version: 1, text: aliased, overlaid: true };
    opened.get(caller)!.set(same.uri, same);
    documents.set(caller, same);
    files.activated(same, aliased);
    files.publish(job('module', [owner], []));
    expect(
      sent.filter((each) => each.uri === pathToFileURL(owner).href).at(-1)!.diagnostics[0]!.relatedInformation,
    ).toEqual([
      {
        ...diagnostic!.relatedInformation![0]!,
        location: { ...diagnostic!.relatedInformation![0]!.location, uri: same.uri },
      },
    ]);

    // A fourth whose text differs inside the related expression: it has no place there, and is dropped, the diagnostic kept.
    const inside = aliased.replace('user.avatar', 'user.av_atar');
    const differs: Document = { uri: 'file:///qa/Differs.tsx', path: caller, version: 1, text: inside, overlaid: true };
    opened.get(caller)!.set(differs.uri, differs);
    documents.set(caller, differs);
    files.activated(differs, aliased);
    files.publish(job('module', [owner], []));
    const [kept] = sent.filter((each) => each.uri === pathToFileURL(owner).href).at(-1)!.diagnostics;
    expect(kept!.code).toBe('TACTIQL1135');
    expect(kept!.relatedInformation).toBeUndefined();
  });
});

describe('framing', () => {
  it('reads messages split across chunks and several in one, counting the length in bytes, and answers what is not JSON', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const read: Message[] = [];
    new Connection(
      input,
      output,
      (message) => read.push(message),
      () => {},
    );
    const frame = (body: string) => `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    const one = frame(JSON.stringify({ jsonrpc: '2.0', method: 'a', params: { text: '🎉 é' } }));
    const two = frame(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'b' }));
    const bytes = Buffer.from(one + two + frame('{ not json'));
    input.write(bytes.subarray(0, 10));
    input.write(bytes.subarray(10, 40));
    expect(read).toEqual([]);
    input.write(bytes.subarray(40));
    expect(read).toEqual([
      { jsonrpc: '2.0', method: 'a', params: { text: '🎉 é' } },
      { jsonrpc: '2.0', id: 1, method: 'b' },
    ]);
    const answer = output.read() as Buffer;
    expect(answer.toString('utf8')).toMatch(
      /^Content-Length: \d+\r\n\r\n\{"jsonrpc":"2.0","id":null,"error":\{"code":-32700/,
    );
  });
});

describe('the protocol before and around initialize', () => {
  it('drops notifications before initialize and after shutdown (QA findings 2 and 5), refuses a second initialize (QA finding 3), and ignores $/ notifications without a log line', async () => {
    // A project whose config names no schema on disk: were a document taken, its project would start (and fail).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-proto-')));
    try {
      writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'missing.graphql' }));
      const file = join(root, 'Page.tsx');
      const input = new PassThrough();
      const output = new PassThrough();
      const exited = serve(input, output, '0.0.0');
      const read: Message[] = [];
      let wake = () => {};
      new Connection(
        output,
        new PassThrough(),
        (message) => {
          read.push(message);
          wake();
        },
        () => {},
      );
      const client = new Connection(
        new PassThrough(),
        input,
        () => {},
        () => {},
      );
      const reply = async (id: number) => {
        for (;;) {
          const found = read.find((message) => 'id' in message && message.id === id && !('method' in message));
          if (found) return found as { result?: unknown; error?: { code: number } };
          await new Promise<void>((resolve) => (wake = resolve));
        }
      };
      const open = {
        textDocument: {
          uri: pathToFileURL(file).href,
          languageId: 'typescriptreact',
          version: 1,
          text: 'export {};\n',
        },
      };

      client.notify('textDocument/didOpen', open);
      client.send({ jsonrpc: '2.0', id: 1, method: 'tactiql/status', params: null });
      expect((await reply(1)).error?.code).toBe(-32002);
      client.send({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { processId: null, rootUri: null, capabilities: {} },
      });
      expect((await reply(2)).result).toMatchObject({ capabilities: { positionEncoding: 'utf-16' } });
      client.send({
        jsonrpc: '2.0',
        id: 3,
        method: 'initialize',
        params: { processId: null, rootUri: null, capabilities: {} },
      });
      expect((await reply(3)).error?.code).toBe(-32600);
      client.notify('initialized', {});
      client.notify('$/cancelRequest', { id: 3 });
      client.notify('$/setTrace', { value: 'off' });
      client.notify('$/someone/else', {});
      client.send({ jsonrpc: '2.0', id: 4, method: 'tactiql/status', params: null });
      // The document opened before initialize was not taken: no project.
      expect((await reply(4)).result).toMatchObject({ projects: [], stopped: [] });
      expect(read.filter((message) => 'method' in message && message.method === 'window/logMessage')).toEqual([]);
      client.send({ jsonrpc: '2.0', id: 5, method: 'shutdown', params: null });
      await reply(5);
      // After shutdown too, a notification but exit is dropped: no project takes the document.
      const opens = vi.spyOn(Project.prototype, 'open');
      client.notify('textDocument/didOpen', open);
      client.send({ jsonrpc: '2.0', id: 6, method: 'tactiql/status', params: null });
      expect((await reply(6)).error?.code).toBe(-32600);
      expect(opens).not.toHaveBeenCalled();
      opens.mockRestore();
      client.notify('exit', null);
      expect(await exited).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
