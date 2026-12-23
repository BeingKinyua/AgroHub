/** UI-only presentation rules for the existing latest-100 fulfillment snapshot. */
export const ORDER_SNAPSHOT_LIMIT = 100;
const nonActiveStatuses = new Set(["Draft", "Delivered", "Closed", "Cancelled"]);
export const isUnfulfilledOrderStatus = (status: string): boolean => !nonActiveStatuses.has(status);
/** Returns null rather than an inaccurate total whenever the snapshot hits the backend cap. */
export function persistentUnfulfilledBadge(orders: ReadonlyArray<{ status: string }>): number | null {
  if (orders.length >= ORDER_SNAPSHOT_LIMIT) return null;
  return orders.filter((order) => isUnfulfilledOrderStatus(order.status)).length;
}

/** The customer master currently has no street address, only a zone and county.
 * Never fabricate a destination from a default or another customer's record. */
export function customerDeliveryLocation(customer: {
  county?: string | null; delivery_zone?: string | null;
} | null): string | null {
  const zone = customer?.delivery_zone?.trim();
  const county = customer?.county?.trim();
  if (!zone || !county) return null;
  const location = zone + ", " + county;
  return location.length >= 6 ? location : null;
}

export const isConfirmedOrderActivity = (status: string): boolean => status === "Confirmed";
