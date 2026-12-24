import assert from "node:assert/strict";
import {cycleHealth,insightsFromOperational,type CustomerRecord,type OperationalCustomerMetric} from "./customer-model";
const base:CustomerRecord={
 id:"INST-1",name:"School",segment:"School",is_institutional:true,contact_person:"Buyer",email:"a@example.com",
 phone:"+254700000000",county:"Kiambu",delivery_zone:"Ruiru",payment_terms:"Net 30",credit_limit_kes:0,
 outstanding_balance_kes:0,contract_status:"Active",tender_reference:null,recurring_cadence:"Daily",
 status:"Active",created_at:"2026-01-01",
};
const customers=[base,{...base,id:"RET-1",name:"Retail",segment:"Retail",is_institutional:false,recurring_cadence:"Ad-hoc"}];
const rows:OperationalCustomerMetric[]=[
 {customerId:"INST-1",periodOrders:2,periodValueKes:2000,firstOrderDate:"2026-12-01",
  lastOrderDate:"2026-12-20",lastVerifiedDeliveryDate:"2026-12-20",fillRate:95},
 {customerId:"RET-1",periodOrders:1,periodValueKes:500,firstOrderDate:"2026-12-23",
  lastOrderDate:"2026-12-23",lastVerifiedDeliveryDate:null,fillRate:100},
];
const result=insightsFromOperational(customers,rows,"2026-12-24",30);
assert.equal(result.active,2);
assert.equal(result.institutional,1);
assert.equal(result.retail,1);
assert.equal(result.repeated,1);
assert.equal(result.repeatRate,50);
assert.equal(result.total,2500);
assert.equal(result.top3Share,100);
assert.equal(result.institutionalAov,1000);
assert.equal(result.retailAov,500);
assert.equal(result.acquired,2);
assert.equal(result.dormant,1);
assert.equal(cycleHealth("Daily","2026-12-20","2026-12-24"),"Off-cycle");
assert.equal(cycleHealth("Ad-hoc","2026-12-01","2026-12-24"),"Ad-hoc");
assert.equal(cycleHealth("Weekly",null,"2026-12-24"),"No history");
console.log("Phase 3 Customer operational insights: 14 checks passed.");
