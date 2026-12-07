import { locale } from '../ambient/session';
import { ViewerContext } from './viewer';

// Reads the viewer where it is shown: no prop on the way down.
export function Header() {
  const session = useContext(ViewerContext);
  return (
    <h1>
      {session?.viewer?.name}
      {session?.viewer?.avatar({ size: locale.value === 'en' ? 32 : 48 })}
    </h1>
  );
}
