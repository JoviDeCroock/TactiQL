// Run the production browser bundles without the test runner's DOM or Node globals.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { compileLimit } from '../vitest.shared.ts';
import { state } from '../examples/ssr/server/graphql.ts';
import { startServer } from '../examples/ssr/server/index.ts';

process.env.NODE_ENV = 'production';
const browser = await chromium.launch({ timeout: compileLimit(3) });
const errors = [];

async function tab() {
  // A separate cookie jar for each visitor.
  const page = await browser.newPage();
  page.setDefaultTimeout(compileLimit(3));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return page;
}

async function switchAccounts() {
  const page = await tab();
  // This app has an in-page GraphQL server. Serve just the built files.
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://session.test' || !/^\/(?:assets\/[\w.-]+)?$/.test(pathname)) return route.abort();
    return route.fulfill({ path: join(import.meta.dirname, '../examples/session/dist', pathname === '/' ? 'index.html' : pathname) });
  });
  await page.goto('http://session.test/');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Alice');
  await page.getByRole('textbox').fill('A private draft for Alice');
  await click('Bob');
  await page.getByText('Call mum').waitFor();
  // Submit without typing. A stale input would post Alice's draft as Bob.
  await click('Add a note');
  await page.getByRole('listitem').nth(1).waitFor();
  assert.deepEqual(await page.getByRole('listitem').allTextContents(), ['Call mum', 'A note of Bob']);
  await click('Sign out');
  await page.getByRole('textbox').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('listitem').count(), 0);
  await page.close();
  console.log('Checked account switching and form submission in Preact.');
}

async function hydrateVisitors() {
  const app = await startServer({ production: true });
  const { promise, resolve } = Promise.withResolvers();
  state.comments = () => promise;
  const visitors = ['Ada', 'Grace'];
  try {
    const pages = await Promise.all(visitors.map(() => tab()));
    // Both visitors must see their own page while the same deferred part
    // is still in flight. Do not rely on how quickly the server answers.
    await Promise.all(pages.map(async (page, index) => {
      const name = visitors[index];
      await page.goto(`${app.url}/sign-in?name=${name.toLowerCase()}`, { waitUntil: 'commit' });
      await page.locator('.comments-pending').first().waitFor();
      assert.equal(await page.locator('#name').innerText(), name);
    }));
    resolve();
    await Promise.all(pages.map(async page => {
      await page.waitForLoadState('load');
      await page.locator('.comments').nth(2).waitFor();
      await page.getByRole('button', { name: 'More' }).click();
      await page.locator('#feed li').nth(3).waitFor();
    }));
    // Hydration reuses the streamed results. Only the two clicks need a
    // browser request, one for each account.
    assert.deepEqual(state.requests.filter(r => r.from === 'browser').map(r => [r.user, r.operation]).sort(), [
      ['ada', 'App_Feed_feedPagesQuery'],
      ['grace', 'App_Feed_feedPagesQuery'],
    ]);
    await Promise.all(pages.map(page => page.close()));
    console.log('Checked two concurrent React streams, hydration and pagination.');
  } finally {
    resolve();
    await app.close();
  }
}

try {
  await switchAccounts();
  await hydrateVisitors();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
