"use client";

import { useEffect, useState } from "react";
import type { FinanceSnapshot } from "@/lib/features/finance/contract";
import type { InventorySnapshot } from "@/lib/features/inventory-module/contract";

export type PersistentDashboardFeed = {
  finance: FinanceSnapshot | null;
  inventory: InventorySnapshot | null;
  financeError: boolean;
  inventoryError: boolean;
  updatedAt: string | null;
};
export function usePersistentDashboardFeed(financeEnabled: boolean, inventoryEnabled: boolean) {
  const [feed, setFeed] = useState<PersistentDashboardFeed>({
    finance: null, inventory: null, financeError: false, inventoryError: false, updatedAt: null,
  });
  useEffect(() => {
    if (!financeEnabled && !inventoryEnabled) return;
    let active = true;
    let controller: AbortController | null = null;
    async function refresh() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      async function read<T extends { ok: boolean }>(url: string): Promise<T> {
        const response = await fetch(url, {
          cache: "no-store", credentials: "same-origin", signal: request.signal,
        });
        if (!response.ok) throw new Error("Snapshot unavailable");
        const data = await response.json() as T;
        if (!data.ok) throw new Error("Snapshot invalid");
        return data;
      }
      const [finance, inventory] = await Promise.all([
        financeEnabled ? read<FinanceSnapshot>("/api/bos/finance").catch(() => null) : Promise.resolve(null),
        inventoryEnabled ? read<InventorySnapshot>("/api/bos/inventory?tab=batches&risk=expiring&page=1&pageSize=50").catch(() => null) : Promise.resolve(null),
      ]);
      if (!active || request.signal.aborted) return;
      setFeed({
        finance, inventory,
        financeError: financeEnabled && !finance,
        inventoryError: inventoryEnabled && !inventory,
        updatedAt: new Date().toISOString(),
      });
    }
    const onFocus = () => { if (document.visibilityState === "visible") void refresh(); };
    void refresh();
    window.addEventListener("agrohub:orders-updated", refresh);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const timer = window.setInterval(onFocus, 60000);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("agrohub:orders-updated", refresh);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [financeEnabled, inventoryEnabled]);
  return feed;
}
