import type { ShellProps } from '@pracht/core';
import { base, repository } from './guides';
import './style.css';

export function head() {
  return { lang: 'en', meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] };
}

export function Wordmark() {
  return <a class="wordmark" href={base} aria-label="TactiQL home"><span class="mark" aria-hidden="true"><i /></span>TactiQL</a>;
}

export function Shell({ children }: ShellProps) {
  return <>
    <a class="skip" href="#main">Skip to content</a>
    <header class="masthead"><div class="frame bar">
      <div class="brand"><Wordmark /><span class="brand-section">Documentation</span></div>
      <nav aria-label="Site"><a href={base + '#guides'}>Guides</a><a href={repository}>GitHub <span aria-hidden="true">↗</span></a></nav>
    </div></header>
    <main id="main" class="frame">{children}</main>
    <footer class="frame footer"><Wordmark /><nav aria-label="On GitHub"><a href={repository + '/tree/main/docs/guide'}>Full guide <span aria-hidden="true">↗</span></a><a href={repository + '/tree/main/examples'}>Example apps <span aria-hidden="true">↗</span></a></nav></footer>
  </>;
}
