import { Island } from './Island';
import { section } from './section';
import { label, Passed } from './Shared';

const views = { passed: Passed };

export default function Page({ view = 'passed' }: { view?: keyof typeof views }) {
  const View = views[view];
  return <main><h1>{label()}</h1>{section('1')}<Island id="1" /><View id="1" /></main>;
}
