/**
 * Holds the copy of recharts' declarations in the soundness fixtures (`declare module 'recharts'` in
 * fixtures/soundness/src/modules.d.ts) to the package. recharts is not a dependency (CONTRIBUTING, "Running
 * the tests"): set TACTIQL_RECHARTS_DIR to a directory outside the repository where it is installed.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';

const dir = process.env.TACTIQL_RECHARTS_DIR;
const modules = join(import.meta.dirname, 'fixtures', 'soundness', 'src', 'modules.d.ts');

describe.skipIf(!dir)("the copy of recharts' declarations", () => {
  it(
    'declares the keys, data and type parameters the installed recharts does',
    () => {
      const installed = JSON.parse(readFileSync(join(dir!, 'node_modules', 'recharts', 'package.json'), 'utf8'))
        .version as string;
      const text = readFileSync(modules, 'utf8');
      const start = text.indexOf("declare module 'recharts' {");
      const end = text.indexOf('\n}\n', start);
      expect(start).toBeGreaterThan(-1);
      // The copy says which version it is of.
      expect(text.slice(0, start)).toContain(`// recharts ${installed},`);
      writeFileSync(
        join(dir!, 'copy.d.ts'),
        `${text.slice(start, end + 2).replace("declare module 'recharts'", "declare module 'recharts-copy'")}\n`,
      );
      writeFileSync(
        join(dir!, 'check.ts'),
        [
          "import type * as Real from 'recharts';",
          "import type * as Copy from 'recharts-copy';",
          'type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;',
          'type Row = { id: string; text: string; done: boolean; tags: string[] };',
          'export const checks: [',
          '  Equal<Real.DataKey<Row>, Copy.DataKey<Row>>,',
          '  Equal<Real.DataKey<Row, number>, Copy.DataKey<Row, number>>,',
          "  Equal<Parameters<typeof Real.BarChart<Row>>[0]['data'], Copy.CartesianChartProps<Row>['data']>,",
          "  Equal<Real.BarProps<Row, number>['dataKey'], Copy.BarProps<Row, number>['dataKey']>,",
          "  Equal<Real.BarProps<Row, number>['data'], Copy.BarProps<Row, number>['data']>,",
          "  Equal<Real.XAxisProps<Row, string>['dataKey'], Copy.XAxisProps<Row, string>['dataKey']>,",
          "  Equal<Real.PieProps<Row, number>['dataKey'], Copy.PieProps<Row, number>['dataKey']>,",
          "  Equal<Real.PieProps<Row, number>['nameKey'], Copy.PieProps<Row, number>['nameKey']>,",
          "  Equal<Real.PieProps<Row, number>['data'], Copy.PieProps<Row, number>['data']>,",
          // A child's type parameters are its own: Bar and XAxis take theirs apart from the chart's.
          "  Equal<Parameters<typeof Real.Bar<Row, number>>[0]['dataKey'], Copy.BarProps<Row, number>['dataKey']>,",
          "  Equal<Parameters<typeof Real.XAxis<Row, string>>[0]['dataKey'], Copy.XAxisProps<Row, string>['dataKey']>,",
          // A formatter is called with a value of the axis (tickValues.tsx).
          "  Equal<Real.XAxisProps<Row, string>['tickFormatter'], Copy.XAxisProps<Row, string>['tickFormatter']>,",
          '] = [true, true, true, true, true, true, true, true, true, true, true, true];',
          '',
        ].join('\n'),
      );
      const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
      const output = execFileSync(
        process.execPath,
        [
          tsc,
          '--noEmit',
          '--strict',
          '--skipLibCheck',
          '--module',
          'esnext',
          '--moduleResolution',
          'bundler',
          '--target',
          'es2022',
          '--jsx',
          'react-jsx',
          '--types',
          'react',
          'check.ts',
          'copy.d.ts',
        ],
        { cwd: dir!, encoding: 'utf8' },
      );
      expect(output).toBe('');
    },
    compileLimit(10),
  );
});
