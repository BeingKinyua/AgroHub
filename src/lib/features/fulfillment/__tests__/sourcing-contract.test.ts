import assert from "node:assert/strict";
import {fulfillmentSourcingSchema,fulfillmentSourcingQuery} from "../sourcing-contract";
let count=0;
function good(body:unknown){const result=fulfillmentSourcingSchema.safeParse(body);assert(result.success,JSON.stringify(result.error?.issues));count++;}
function bad(body:unknown){assert.equal(fulfillmentSourcingSchema.safeParse(body).success,false);count++;}
const purchase={action:"create_direct_pr",idempotencyKey:"once-001",
 orderId:"ORD-001",supplierId:"SUP-01",expectedDate:"2026-12-19",
 lines:[{product_id:"P001",customer_order_line_id:"LINE-01",quantity:300,unit_cost_kes:125.99}]};
good(purchase);
const receipt={action:"receive_direct_goods",idempotencyKey:"receipt-001",
 purchaseOrderId:"PO-001",receiptDate:"2026-12-18",
 receiptRef:"REF-001",supplierInvoiceRef:"INVOICE-001",dueDate:"2027-01-18",
 lines:[{purchase_order_line_id:"00000000-0000-4000-8000-000000000001",
 quantity:300,unit_cost_kes:125.99}]};
good(receipt);
for(const value of [0,-1,0.0001,Infinity,NaN,null,"50"]){
 bad({...purchase,lines:[{...purchase.lines[0],quantity:value}]});
 bad({...receipt,lines:[{...receipt.lines[0],quantity:value}]});
}
for(const value of [0,-1,Infinity,NaN,null,"50"]){
 bad({...purchase,lines:[{...purchase.lines[0],unit_cost_kes:value}]});
 bad({...receipt,lines:[{...receipt.lines[0],unit_cost_kes:value}]});
}
for(const payload of [
 {...purchase,idempotencyKey:" "},{...purchase,orderId:""},
 {...purchase,supplierId:""},{...purchase,expectedDate:"invalid"},
 {...purchase,lines:[]},{...purchase,lines:[{...purchase.lines[0],extra:"unexpected"}]},
 {...purchase,randomData:"unexpected"},
 {...receipt,receiptRef:""},{...receipt,supplierInvoiceRef:""},
 {...receipt,receiptDate:"invalid"},{...receipt,purchaseOrderId:""},
 {...receipt,lines:[]},{...receipt,lines:[{...receipt.lines[0],purchase_order_line_id:"bad"}]},
 {...receipt,randomData:5},
 {action:"forged",idempotencyKey:"once-001"},null,[],
])bad(payload);
assert(fulfillmentSourcingQuery.safeParse({orderId:"ORDER-1"}).success);count++;
assert(!fulfillmentSourcingQuery.safeParse({orderId:""}).success);count++;
assert(!fulfillmentSourcingQuery.safeParse({orderId:"x".repeat(161)}).success);count++;
assert(!fulfillmentSourcingQuery.safeParse({orderId:"O",other:"oops"}).success);count++;
console.log(`Phase 3D sourcing contract: ${count} checks passed.`);
