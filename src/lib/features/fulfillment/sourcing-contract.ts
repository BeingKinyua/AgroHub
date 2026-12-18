import {z} from "zod";
const id=z.string().trim().min(1).max(160);
const qty=z.number().finite().positive().max(99999999999.999).refine(
 n=>Math.abs(n*1000-Math.round(n*1000))<0.000001,
 "No more than three decimal places",
);
const money=z.number().finite().positive().max(99999999999.99);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const fulfillmentSourcingSchema=z.discriminatedUnion("action",[
 z.object({action:z.literal("create_direct_pr"),idempotencyKey:id,
  orderId:id,supplierId:id,expectedDate:date,
  lines:z.array(z.object({product_id:id,customer_order_line_id:id,
   quantity:qty,unit_cost_kes:money}).strict()).min(1).max(100),
 }).strict(),
 z.object({action:z.literal("receive_direct_goods"),idempotencyKey:id,
  purchaseOrderId:id,receiptDate:date,
  receiptRef:z.string().trim().min(2).max(160),
  supplierInvoiceRef:z.string().trim().min(2).max(160),
  dueDate:date.optional(),
  lines:z.array(z.object({purchase_order_line_id:z.string().uuid(),
   quantity:qty,unit_cost_kes:money}).strict()).min(1).max(100),
 }).strict(),
]);
export type FulfillmentSourcingAction=z.infer<typeof fulfillmentSourcingSchema>;
export const fulfillmentSourcingQuery=z.object({orderId:id}).strict();
export type FulfillmentSourcingSnapshot={
 ok:true;
 suppliers:Array<{id:string;name:string;status:string}>;
 offerings:Array<{id:string;supplier_id:string;product_id:string;current_cost_kes:number;min_order_qty:number;availability:string}>;
 purchaseOrders:Array<{id:string;po_number:string;status:string;supplier_name:string;expected_date:string|null;total_kes:number}>;
 purchaseOrderLines:Array<{id:string;purchase_order_id:string;product_id:string;customer_order_line_id:string;
  product_name:string;ordered_quantity:number;quoted_unit_cost_kes:number}>;
 receipts:Array<{purchase_order_line_id:string;received_quantity:number}>;
};
