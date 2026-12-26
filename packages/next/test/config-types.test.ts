/** `withTactiql()` takes a config typed as `create-next-app` writes it: the type check is the test. */
import type { NextConfig } from 'next';
import { expect, it } from 'vitest';
import { withTactiql } from '../src/index.ts';

it('takes a config typed NextConfig and gives one back', () => {
  const typed: NextConfig = {
    reactStrictMode: true,
    turbopack: { rules: {} },
    webpack: (config, { isServer }) => (isServer ? config : config),
  };
  const kept: NextConfig = withTactiql(typed);
  const inline: NextConfig = withTactiql({ poweredByHeader: false, webpack: (config) => config });
  const none: NextConfig = withTactiql();
  expect([kept.reactStrictMode, inline.poweredByHeader, typeof none.webpack]).toEqual([true, false, 'function']);
});
