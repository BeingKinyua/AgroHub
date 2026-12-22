import { z } from "zod";

const id = z.string().trim().min(1).max(160);
const note = z.string().trim().max(2000);
const amount = z.number().finite().positive().max(99999999999.999).refine(
  (value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.000001,
  "Quantity must have at most three decimals",
);
const nonnegative = z.number().finite().min(0).max(99999999999.999).refine(
  (value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.000001,
  "Quantity must have at most three decimals",
);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const base = { idempotencyKey: id };
const orderLine = z.object({
  product_id: id,
  quantity: amount,
  unit_price_kes: z.number().finite().positive(),
}).strict();
const commands = [
  z.object({
    action: z.literal("create_order"), ...base,
    order: z.object({
      customer_id: id,
      channel: z.enum(["Institutional Contract","Recurring Delivery","Walk-in","Online Store"]),
      status: z.literal("Confirmed"),
      requested_delivery_date: date,
      delivery_address: z.string().trim().min(6).max(1000).optional(),
      lines: z.array(orderLine).min(1).max(100),
    }).strict(),
  }).strict(),
  z.object({action:z.literal("register_driver"),...base,
    fullName:z.string().trim().min(3).max(160),
    licenseNumber:id,phone:z.string().trim().max(60).optional(),
  }).strict(),
  z.object({action:z.literal("register_vehicle"),...base,
    registration:id,description:note.optional(),
    capacityKg:amount.optional(),
  }).strict(),
  z.object({action:z.literal("pack"),...base,orderId:id,
    lines:z.array(z.object({orderLineId:id,quantity:amount}).strict()).min(1).max(100),
  }).strict(),
  z.object({action:z.literal("schedule"),...base,driverId:z.string().uuid(),
    vehicleId:z.string().uuid(),deliveryDate:date,
    stops:z.array(z.object({packId:z.string().uuid(),
      deliveryAddress:z.string().trim().min(6).max(1000)}).strict()).min(1).max(30),
  }).strict(),
  z.object({action:z.literal("dispatch"),...base,runId:z.string().uuid()}).strict(),
  z.object({action:z.literal("record_pod"),...base,stopId:z.string().uuid(),
    recipientName:z.string().trim().min(2).max(160),recipientRole:note.optional(),
    notes:note.optional(),
    evidenceUrls:z.array(z.string().url().refine(value=>{
      try{return new URL(value).protocol==="https:";}catch{return false;}
    },"Only HTTPS evidence links are accepted.")).max(10).optional(),
    lines:z.array(z.object({dispatchLineId:z.string().uuid(),
      receivedQty:nonnegative,acceptedQty:nonnegative,rejectedQty:nonnegative}).strict()).min(1).max(100),
  }).strict(),
  z.object({action:z.literal("verify_pod"),...base,podId:z.string().uuid(),
    resolution:z.enum(["Accept Final Quantities","Schedule Re-delivery"]),
    resolutionNotes:note.optional(),replacementDate:date.optional(),
  }).strict(),
] as const;
export const fulfillmentActionSchema=z.discriminatedUnion("action",commands);
export type FulfillmentAction=z.infer<typeof fulfillmentActionSchema>;
export const fulfillmentQuerySchema=z.object({
  orderId:id.optional(),runId:z.string().uuid().optional(),
}).strict();
export const fulfillmentPermissions: Record<FulfillmentAction["action"],string>={
  create_order:"orders.create",register_driver:"fleet.manage",
  register_vehicle:"fleet.manage",pack:"fulfillment.manage",
  schedule:"deliveries.assign",dispatch:"deliveries.dispatch",
  record_pod:"deliveries.dispatch",verify_pod:"fulfillment.manage",
};
export function fulfillmentError(error:{code?:string;message?:string}|null){
  if(error?.code==="42501") return {status:403,error:"Required operation permission is missing.",retryable:false};
  if(error?.code==="P0002") return {status:404,error:error?.message??"Referenced record unavailable.",retryable:false};
  if(error?.code==="23505") return {status:409,error:error?.message??"Duplicate operation.",retryable:false};
  if(error?.code==="23514"||error?.code==="22023") return {status:409,error:error?.message??"Invalid fulfillment transition.",retryable:false};
  if(["40001","40P01","55P03"].includes(error?.code??"")) return {
    status:409,error:"Concurrent change detected. Retry unchanged payload with the same idempotency key.",retryable:true,
  };
  return {status:503,error:"Unable to confirm fulfillment transaction. Retry unchanged request with the same key.",retryable:true};
}

export type FulfillmentOrder={
  id:string;number:string;status:string;customerId:string;customerName:string;
  date:string;requestedDate:string;deliveryAddress:string|null;totalKes:number;paymentStatus:string;
};
export type FulfillmentLine={
  id:string;orderId:string;productId:string;productName:string;sku:string;unit:string;
  orderedQty:number;fulfilledQty:number;unitPriceKes:number;
  warehouseCommittedQty:number;directCommittedQty:number;unallocatedQty:number;
};
export type FulfillmentSource={
  id:string;orderLineId:string;productId:string;sourceType:string;
  sourceRecordId:string;batchId:string|null;purchaseOrderLineId:string|null;
  sourceQty:number;packedQty:number;remainingToPack:number;dispatchedQty:number;settledQty:number;
};
export type FulfillmentPack={id:string;orderId:string;status:string;packedAt:string;quantity:number;scheduled:boolean};
export type FulfillmentPackLine={id:string;packId:string;sourceId:string;orderLineId:string;quantity:number};
export type FulfillmentRun={
  id:string;status:string;deliveryDate:string;driverId:string;driverName:string;
  vehicleId:string;vehicleRegistration:string;dispatchedAt:string|null;stopCount:number;
};
export type FulfillmentStop={
  id:string;runId:string;packId:string;orderId:string;orderNumber:string;
  status:string;sequence:number;address:string;
};
export type FulfillmentDispatchLine={
  id:string;stopId:string;orderLineId:string;sourceId:string;quantity:number;productName:string;unit:string;
};
export type FulfillmentPod={
  id:string;stopId:string;orderId:string;recipientName:string;recipientRole:string;
  notes:string;evidenceUrls:string[];status:string;hasDiscrepancies:boolean;
  resolutionAction:string|null;resolutionNotes:string|null;recordedAt:string;verifiedAt:string|null;
};
export type FulfillmentPodLine={
  id:string;podId:string;dispatchLineId:string;orderLineId:string;sourceId:string;
  expectedQty:number;receivedQty:number;acceptedQty:number;rejectedQty:number;
  shortageQty:number;excessQty:number;
};
export type BillingHandoff={
  id:string;podId:string;orderId:string;status:string;billableTotalKes:number;createdAt:string;
  lines:Array<{orderLineId:string;billableQty:number;unitPriceKes:number;lineTotalKes:number}>;
};
export type FulfillmentSnapshot={
  ok:true;orders:FulfillmentOrder[];selectedOrderId:string|null;lines:FulfillmentLine[];
  sources:FulfillmentSource[];packs:FulfillmentPack[];packLines:FulfillmentPackLine[];
  runs:FulfillmentRun[];selectedRunId:string|null;stops:FulfillmentStop[];
  dispatchLines:FulfillmentDispatchLine[];pods:FulfillmentPod[];podLines:FulfillmentPodLine[];
  billingHandoffs:BillingHandoff[];
  replacementCases:Array<{id:string;orderId:string;orderLineId:string;requiredQty:number;requestedDate:string|null;status:string}>;
  drivers:Array<{id:string;name:string;license:string;phone:string|null;status:string}>;
  vehicles:Array<{id:string;registration:string;description:string;capacityKg:number|null;status:string}>;
  customers:Array<{id:string;name:string;status:string}>;
  products:Array<{id:string;name:string;sku:string;unit:string;priceKes:number}>;
  capabilities:{
    canCreateOrder:boolean;canPack:boolean;canAssign:boolean;canDispatch:boolean;
    canManageFleet:boolean;canIssueInvoice:boolean;
  };
};
