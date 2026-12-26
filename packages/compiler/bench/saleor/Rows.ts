import type { Category, Channel, PageInfo } from './tactiql';

export function categoryRow(category: Category) {
  return [category.id, category.name, category.children()?.totalCount, category.products()?.totalCount];
}

export function channelRow(channel: Channel) {
  const { id, isActive, name, slug, currencyCode, defaultCountry, stockSettings } = channel;
  return [
    id,
    isActive,
    name,
    slug,
    currencyCode,
    defaultCountry.code,
    defaultCountry.country,
    stockSettings.allocationStrategy,
  ];
}

export function page(info: PageInfo) {
  return [info.hasNextPage, info.hasPreviousPage, info.startCursor, info.endCursor];
}
