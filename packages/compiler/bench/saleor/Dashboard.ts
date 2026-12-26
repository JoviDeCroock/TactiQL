// These reads are independent of the Apollo documents the benchmark compares them with.
import { buildChannelShippingZoneCountMap } from '@dashboard/channels/utils/channelListSetup';
import { mapNodeToChoice } from '@dashboard/utils/maps';
import { startQuery, type CategoryFilterInput, type CategorySortingInput, type ProductFilterInput } from './tactiql';
import { categoryRow, channelRow, page } from './Rows';

export function BaseChannels() {
  return startQuery().channels?.map((channel) => channelRow(channel));
}

export function ChannelBySlug(slug: string) {
  const channel = startQuery().channel({ slug });
  return channel && [channel.id, channel.slug];
}

export function ChannelsListShippingCoverage() {
  const zones = startQuery().shippingZones({ first: 100 });
  if (!zones || zones.pageInfo.hasNextPage) return undefined;
  // Saleor's helper takes mutable arrays. Project the readonly response into its input.
  return buildChannelShippingZoneCountMap(
    zones.edges.map(({ node }) => ({
      channels: node.channels.map((channel) => ({ id: channel.id })),
    })),
  );
}

export function WarehouseStockCount(id: string) {
  return startQuery().warehouse({ id })?.stocks({ first: 1 })?.totalCount;
}

export function WarehouseChannelMembershipCounts() {
  const query = startQuery();
  // Only the dashboard's generic helper reads each channel's name.
  return [mapNodeToChoice([...(query.channels ?? [])]), query.warehouses({ first: 1 })?.totalCount];
}

export function WarehouseChannelMembershipMatrix() {
  return startQuery().channels?.map((channel) => [channel.id, channel.warehouses.map((warehouse) => warehouse.id)]);
}

export function ProductCount(filter: ProductFilterInput, channel: string) {
  return startQuery().products({ filter, channel })?.totalCount;
}

export function CategoryChildren(id: string, first: number, after: string) {
  const children = startQuery().category({ id })?.children({ first, after });
  return children && [children.edges.map(({ node }) => categoryRow(node)), page(children.pageInfo)];
}

export function RootCategories(
  first: number,
  after: string,
  last: number,
  before: string,
  filter: CategoryFilterInput,
  sort: CategorySortingInput,
) {
  const categories = startQuery().categories({ level: 0, first, after, last, before, filter, sortBy: sort });
  return categories && [categories.edges.map(({ node }) => categoryRow(node)), page(categories.pageInfo)];
}
