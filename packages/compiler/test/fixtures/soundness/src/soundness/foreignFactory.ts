// @ts-expect-error The package is intentionally unavailable to the checker.
import { makeWidget } from 'missing-widget-package';

export const Widget = makeWidget((props: unknown) => props);
