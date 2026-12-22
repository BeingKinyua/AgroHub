"use client";

import { useParams } from "next/navigation";
import { PersistentOrdersWorkspace } from "@/components/orders/PersistentOrdersWorkspace";

export default function OrderDetailsPage() {
  const params = useParams<{ orderId: string }>();
  return <PersistentOrdersWorkspace detailOrderId={params.orderId} />;
}
