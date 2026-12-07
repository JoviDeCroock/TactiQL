import { getApi } from '../../api';
import { promised } from '../../queries';
import { Mapped } from '../promise/Lost';

export default function MappedPage() {
  const author = getApi().fetch(promised).then((todo) => todo?.author ?? null);
  return <Mapped author={author} />;
}
