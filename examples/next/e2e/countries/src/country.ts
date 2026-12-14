import { cookies } from 'next/headers';
import type { CountryCode } from './graphql';

const COUNTRIES: readonly string[] = ['CA', 'US', 'MX'] satisfies CountryCode[];

/**
 * The visitor's country: their `country` cookie, Canada without one. Reading `cookies()` makes
 * the page that calls it render for each request: never at build time, never from a cache.
 */
export async function visitorCountry(): Promise<CountryCode> {
  const value = (await cookies()).get('country')?.value;
  return value !== undefined && COUNTRIES.includes(value) ? (value as CountryCode) : 'CA';
}
