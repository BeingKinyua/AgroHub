"use client";

import { useEffect, useState } from "react";
import type { FulfillmentOrder, FulfillmentSnapshot } from "@/lib/features/fulfillment/contract";
import { isConfirmedOrderActivity } from "@/components/orders/order-presentation";

/** Shared presentation feed for confirmed orders. Uses the existing authenticated
 * fulfillment endpoint; it does not create a second order/notification store. */
export function useConfirmedOrderFeed(enabled: boolean) {
  const [orders, setOrders] = useState<FulfillmentOrder[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setOrders([]);
      setReady(false);
      return;
    }
    let active = true;
    let controller: AbortController | null = null;
    async function refresh() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      try {
        const response = await fetch("/api/bos/fulfillment", {
          cache: "no-store", credentials: "same-origin", signal: request.signal,
        });
        if (!response.ok) throw new Error("Unable to load orders");
        const result = await response.json() as FulfillmentSnapshot;
        if (!result.ok || !Array.isArray(result.orders)) throw new Error("Invalid order snapshot");
        if (active && !request.signal.aborted) {
          setOrders(result.orders);
          setReady(true);
          setError(false);
        }
      } catch {
        if (active && !request.signal.aborted) {
          setOrders([]);
          setError(true);
          setReady(true);
        }
      }
    }
    const onFocus = () => { if (document.visibilityState === "visible") void refresh(); };
    void refresh();
    window.addEventListener("agrohub:orders-updated", refresh);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const interval = window.setInterval(onFocus, 60000);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(interval);
      window.removeEventListener("agrohub:orders-updated", refresh);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [enabled]);
  return { confirmedOrders: orders.filter((order) => isConfirmedOrderActivity(order.status)), allOrders: orders, ordersUnavailable: error, ordersReady: ready, isLimited: orders.length >= 100 };
}

export const persistentOrderHref = (id: string) => "/orders/" + encodeURIComponent(id);
