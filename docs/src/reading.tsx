import type { ComponentChildren } from 'preact';
import { base, guides, repository } from './guides';

export function Code({ file, children }: { file: string; children: string }) {
  return <figure class="code-block"><figcaption>{file}</figcaption><pre><code>{children}</code></pre></figure>;
}

export function Source({ path, children }: { path: string; children: ComponentChildren }) {
  return <a href={repository + '/blob/main/' + path}>{children}</a>;
}

export function Guide({ path, intro, children }: { path: typeof guides[number]['path']; intro: string; children: ComponentChildren }) {
  const index = guides.findIndex(guide => guide.path === path);
  const guide = guides[index];
  const next = guides[index + 1];
  const menu = <nav aria-label="Documentation chapters"><a href={base}>Overview</a>{guides.map(item =>
    <a href={base + item.path} aria-current={path === item.path ? 'page' : undefined} key={item.path}>{item.title}</a>)}</nav>;
  return <div class="guide-layout">
    <aside><div class="desktop-menu"><p>Field guide</p>{menu}</div><details class="mobile-menu"><summary>Browse the guide</summary>{menu}</details></aside>
    <article class="article"><header><h1>{guide.title}</h1><p class="lead">{intro}</p></header>
      {children}
      <a class="next" href={next ? base + next.path : base + '#guides'}><span>{next ? 'Read next' : 'Back to'}</span><strong>{next?.title ?? 'All guides'} <span aria-hidden="true">→</span></strong></a>
    </article>
  </div>;
}
