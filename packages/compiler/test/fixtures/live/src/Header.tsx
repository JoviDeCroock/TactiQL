import { author, title } from './queries';
import { current } from './reexport';

export function Header() {
  return <header>{title.value} by {author.value.name} ({current.data.value?.id})</header>;
}
