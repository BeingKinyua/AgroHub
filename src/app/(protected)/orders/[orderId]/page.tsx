"use client";

import { useParams } from "next/navigation";
import { PersistentOrdersWorkspace } from "@/components/orders/PersistentOrdersWorkspace";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";

export default function OrderDetailsPage() {
  const params = useParams<{ orderId: string }>();
  return <ModuleDocumentsShell module="orders" entityId={params.orderId} entityType="order"><PersistentOrdersWorkspace detailOrderId={params.orderId} /></ModuleDocumentsShell>;
}
