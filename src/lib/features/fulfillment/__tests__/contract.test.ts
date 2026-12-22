import assert from "node:assert/strict";
import {
  fulfillmentActionSchema,fulfillmentQuerySchema,fulfillmentPermissions,fulfillmentError,
} from "../contract";
let pass=0;
function valid(x:unknown) {const r=fulfillmentActionSchema.safeParse(x);assert(r.success,JSON.stringify(r.error?.issues));pass++;return r.data;}
function bad(x:unknown){assert.equal(fulfillmentActionSchema.safeParse(x).success,false);pass++;}
const key="unique-operation-1";
const create={action:"create_order",idempotencyKey:key,order:{
 customer_id:"CUS-201",status:"Confirmed",channel:"Institutional Contract",
 requested_delivery_date:"2026-12-19",delivery_address:"Nairobi, Kenya",
 lines:[{product_id:"PRD-01",quantity:15,unit_price_kes:125}],
}};
valid(create);
valid({action:"register_driver",idempotencyKey:key,fullName:"John Driver",licenseNumber:"ABC-010"});
valid({action:"register_vehicle",idempotencyKey:key,registration:"KDX-000",capacityKg:100});
valid({action:"pack",idempotencyKey:key,orderId:"ORD-01",lines:[{orderLineId:"LINE-01",quantity:1.25}]});
valid({action:"schedule",idempotencyKey:key,driverId:"00000000-0000-4000-8000-000000000001",
 vehicleId:"00000000-0000-4000-8000-000000000002",deliveryDate:"2026-12-19",
 stops:[{packId:"00000000-0000-4000-8000-000000000003",deliveryAddress:"Nairobi, Kenya"}]});
valid({action:"dispatch",idempotencyKey:key,runId:"00000000-0000-4000-8000-000000000004"});
valid({action:"record_pod",idempotencyKey:key,stopId:"00000000-0000-4000-8000-000000000005",
 recipientName:"Test Recipient",lines:[{
  dispatchLineId:"00000000-0000-4000-8000-000000000006",
  receivedQty:10,acceptedQty:9,rejectedQty:1,
 }]});
valid({action:"verify_pod",idempotencyKey:key,podId:"00000000-0000-4000-8000-000000000007",
 resolution:"Accept Final Quantities",resolutionNotes:"Customer verified quantity"});
const evidenceBase={action:"record_pod",idempotencyKey:key,
 stopId:"00000000-0000-4000-8000-000000000005",
 recipientName:"Test Recipient",lines:[{
  dispatchLineId:"00000000-0000-4000-8000-000000000006",
  receivedQty:10,acceptedQty:9,rejectedQty:1,
 }]};
valid({...evidenceBase,evidenceUrls:["https://example.com/pod.jpg"]});
bad({...evidenceBase,evidenceUrls:["javascript:alert(1)"]});
bad({...evidenceBase,evidenceUrls:["http://example.com/file.jpg"]});
for(const action of Object.keys(fulfillmentPermissions)){
 assert(fulfillmentPermissions[action as keyof typeof fulfillmentPermissions].length>0);pass++;
}
for(const v of [0,-1,0.0001,Infinity,NaN,"3",null,undefined]){
 bad({action:"pack",idempotencyKey:key,orderId:"ORD-01",lines:[{orderLineId:"LINE-01",quantity:v}]});
}
for(const v of [-1,0.0001,Infinity,NaN,"3",null]){
 bad({action:"record_pod",idempotencyKey:key,stopId:"00000000-0000-4000-8000-000000000005",
 recipientName:"Recipient",lines:[{
 dispatchLineId:"00000000-0000-4000-8000-000000000006",receivedQty:v,acceptedQty:0,rejectedQty:0,
 }]});
}
for(const extra of ["", " "]) bad({...create,idempotencyKey:extra});
bad({...create,order:{...create.order,status:"Delivered"}});
bad({...create,order:{...create.order,lines:[]}});
bad({...create,order:{...create.order,lines:[{product_id:"P",quantity:3,unit_price_kes:0}]}});
bad({...create,extra:"unexpected"});
bad({action:"dispatch",idempotencyKey:key,runId:"not-a-uuid"});
bad({action:"unsupported",idempotencyKey:key});
bad({action:"schedule",idempotencyKey:key,driverId:"invalid",vehicleId:"invalid",deliveryDate:"invalid",stops:[]});
bad({action:"verify_pod",idempotencyKey:key,podId:"invalid",resolution:"Arbitrary"});
assert(fulfillmentQuerySchema.safeParse({orderId:"ORD-1"}).success);pass++;
assert(fulfillmentQuerySchema.safeParse({runId:"00000000-0000-4000-8000-000000000004"}).success);pass++;
for(const v of [{runId:"x"},{orderId:"x".repeat(161)},{extra:"no"}]){
 assert.equal(fulfillmentQuerySchema.safeParse(v).success,false);pass++;
}
for(const [code,status,retryable] of [
 ["42501",403,false],["P0002",404,false],["23505",409,false],["23514",409,false],
 ["22023",409,false],["40001",409,true],["40P01",409,true],["55P03",409,true],["08006",503,true],
] as const){
 const r=fulfillmentError({code,message:"Test condition"});assert.equal(r.status,status);
 assert.equal(r.retryable,retryable);pass++;
}
console.log(`Phase 3D fulfillment contract: ${pass} checks passed.`);
