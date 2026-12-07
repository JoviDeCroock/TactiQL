import { startQuery } from '../../graphql';
import { LocaleContext } from '../session';

// What the component writes after the start is still a stale write.
export function Written() {
  const query = startQuery();
  const settings = useContext(LocaleContext);
  settings.locale = 'fr';
  return query.todo({ id: '1' })?.note({ locale: settings.locale });
}
