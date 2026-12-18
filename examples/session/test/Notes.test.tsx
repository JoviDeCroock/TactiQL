/**
 * The notes screen on the fixture client: addNote's payload wrapper (a text the server
 * cannot take adds no note, and the message of its `userErrors` shows next to the field;
 * one it takes is added, and the message goes), and the query's `pollInterval`.
 */
import '@preact/signals';
import { Provider } from '@tactiql/runtime/preact';
import { requestLog } from '@tactiql/runtime/testing';
import { render } from 'preact';
import { Suspense } from 'preact/compat';
import { afterAll, expect, it, vi } from 'vitest';
import { defineFixture, mockClient } from '../src/graphql.testing';
import { Notes } from '../src/Notes';

const notes = [{ id: 'n1', text: 'Buy milk' }];
const fixture = defineFixture({
  query: { viewer: () => ({ id: 'u1', name: 'Alice', notes }) },
  mutation: {
    addNote: ({ text }) => {
      if (!text.trim()) return { note: null, userErrors: [{ field: 'text', message: 'Write something first' }] };
      const note = { id: `n${notes.length + 1}`, text };
      notes.push(note);
      return { note, userErrors: [] };
    },
  },
});
const client = mockClient(fixture);
const log = requestLog(client);
const container = document.createElement('div');
document.body.append(container);
const text = () => container.textContent ?? '';
afterAll(() => render(null, container));

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), text()).toBe(true);
}

function submit(value: string) {
  const input = container.querySelector('input')!;
  input.value = value;
  container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

it('shows the userErrors of the payload next to the field, and no note; a text it takes is a note', async () => {
  render(<Provider value={client}><Suspense fallback={<p>Loading…</p>}><Notes /></Suspense></Provider>, container);
  await until(() => text().includes('Buy milk'));
  expect(container.querySelector('input')!.value).toBe('A note of Alice');

  submit('   ');
  await until(() => container.querySelector('[role=alert]')?.textContent === 'Write something first');
  expect(container.querySelector('input')!.getAttribute('aria-invalid')).toBe('true');
  expect(container.querySelectorAll('li')).toHaveLength(1);

  submit('Call mum');
  await until(() => text().includes('Call mum'));
  expect(container.querySelector('[role=alert]')).toBeNull();
  // The refused text returned no Note, so the list was not asked again; the note added was (`after 6`: the entry of that mutation).
  expect(log.sent).toEqual([
    'query session_viewerQuery (mount)',
    'mutation addNote (call)',
    'mutation addNote (call)',
    'query session_viewerQuery (mutation: addNote) after 6',
  ]);
});

it('asks the notes again every 30 seconds: a note added elsewhere shows', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  try {
    render(null, container);
    render(<Provider value={mockClient(fixture)}><Suspense fallback={<p>Loading…</p>}><Notes /></Suspense></Provider>, container);
    await vi.advanceTimersByTimeAsync(50);
    expect(text()).toContain('Buy milk');
    notes.push({ id: 'n9', text: 'From the phone' });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(text()).not.toContain('From the phone');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(text()).toContain('From the phone');
  } finally {
    vi.useRealTimers();
  }
});
