import assert from "node:assert/strict";
import {
 financeActionSchema,financeStatementQuerySchema,
 financeMutationPermissions,financeRpcError,
} from "../contract";
let passed=0;
const good=(v:unknown)=>{const r=financeActionSchema.safeParse(v);
 assert(r.success,JSON.stringify(r.error?.issues));passed++;};
const bad=(v:unknown)=>{assert(!financeActionSchema.safeParse(v).success);passed++;};
const key="finance-retry-key";
const uuid1="00000000-0000-4000-8000-000000000001";
const uuid2="00000000-0000-4000-8000-000000000002";
const issue={action:"issue_invoice",idempotencyKey:key,handoffId:uuid1};
const receipt={action:"record_customer_receipt",idempotencyKey:key,
 customerId:"CUS-01",reference:"PAY-ABC-01",method:"M-Pesa Paybill",
 paymentDate:"2026-12-18",amountKes:6000,
 allocations:[{invoiceId:uuid1,amountKes:1000}],
};
const supplier={action:"record_supplier_disbursement",idempotencyKey:key,
 supplierId:"SUP-01",reference:"BANK-XYZ-01",method:"Bank EFT / RTGS",
 paymentDate:"2026-12-18",amountKes:8000,
 allocations:[{payableId:"SP-01",amountKes:5000}],
};
const allocate={action:"allocate_payment",idempotencyKey:key,
 paymentId:uuid1,allocations:[{invoiceId:uuid2,amountKes:1000}]};
const reconcile={action:"reconcile_payment",idempotencyKey:key,
 paymentId:uuid1,bankStatementRef:"STMT-123",notes:"Matched at bank"};
for(const v of [issue,receipt,supplier,allocate,reconcile])good(v);
good({...receipt,allocations:[]});
good({...supplier,allocations:[]});
good({...allocate,allocations:[{payableId:"AP-01",amountKes:3.25}]});
for(const action of Object.keys(financeMutationPermissions)){
 assert(financeMutationPermissions[action as keyof typeof financeMutationPermissions].startsWith("finance."));
 passed++;
}
for(const amount of [0,-5,0.001,1.234,NaN,Infinity,"100",null]){
 bad({...receipt,amountKes:amount});
 bad({...supplier,amountKes:amount});
 bad({...receipt,allocations:[{invoiceId:uuid1,amountKes:amount}]});
 bad({...allocate,allocations:[{payableId:"AP-01",amountKes:amount}]});
}
for(const v of [
 {...issue,handoffId:"bad"},
 {...issue,idempotencyKey:""},
 {...issue,idempotencyKey:"x".repeat(161)},
 {...issue,role:"administrator"},
 {...receipt,customerId:""},
 {...receipt,reference:""},
 {...receipt,method:"Crypto"},
 {...receipt,paymentDate:"tomorrow"},
 {...receipt,allocations:[{payableId:"AP-1",amountKes:10}]},
 {...receipt,allocations:[{invoiceId:uuid1,amountKes:10,customerId:"other"}]},
 {...supplier,supplierId:""},
 {...supplier,allocations:[{invoiceId:uuid1,amountKes:10}]},
 {...allocate,allocations:[]},
 {...allocate,allocations:[{invoiceId:uuid1,payableId:"AP-01",amountKes:100}]},
 {...reconcile,bankStatementRef:""},
 {...reconcile,paymentId:"not-a-uuid"},
 {action:"force_write",idempotencyKey:key},
 null,[],
])bad(v);
assert(financeStatementQuerySchema.safeParse({customerId:"CUS-01"}).success);passed++;
assert(financeStatementQuerySchema.safeParse({customerId:"CUS-01",from:"2026-12-01",to:"2026-12-18"}).success);passed++;
for(const v of [{customerId:""},{customerId:"CUS-01",from:"bad"},
 {customerId:"CUS-01",owner:"other"},{from:"2026-12-01"}]){
 assert(!financeStatementQuerySchema.safeParse(v).success);passed++;
}
for(const [code,status,retryable] of [
 ["42501",403,false],["P0002",404,false],["23505",409,false],
 ["23514",409,false],["22023",400,false],["22P02",400,false],
 ["40001",409,true],["40P01",409,true],["55P03",409,true],
 ["XX000",503,true],
] as const){
 const err=financeRpcError({code,message:"Test condition"});
 assert.equal(err.status,status);assert.equal(err.retryable,retryable);passed++;
}
console.log("Phase 3E finance contract: "+passed+" assertions passed.");
