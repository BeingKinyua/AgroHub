[Reading 336 lines from start (total: 336 lines, 0 remaining)]

// Phase 3D authenticated HTTP integration, local-only Supabase and Next.js.
// This test MUST NOT receive hosted keys or a hosted API URL.
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {spawnSync} from "node:child_process";
import {createClient} from "@supabase/supabase-js";
import {createServerClient} from "@supabase/ssr";

const localUrl="http://127.0.0.1:54321";
const baseUrl=process.env.TEST_LOCAL_API_URL??"http://127.0.0.1:3000";
const serviceKey=process.env.TEST_LOCAL_SERVICE_ROLE_KEY;
const anonKey=process.env.TEST_LOCAL_ANON_KEY;
if(!baseUrl.startsWith("http://127.0.0.1:")||!serviceKey||!anonKey){
 throw new Error("Local Next.js URL and explicit local-only Supabase keys required.");
}
const probe=await fetch(localUrl+"/auth/v1/health").catch(()=>null);
if(!probe?.ok)throw new Error("Local Supabase Auth is unavailable.");
const admin=createClient(localUrl,serviceKey,{auth:{persistSession:false}});
const browser=createClient(localUrl,anonKey,{auth:{persistSession:false}});
const suffix=randomUUID().slice(0,8);
const email=`phase3d-${suffix}@example.invalid`;
const password=`Local3D-${randomBytes(18).toString("hex")}-A!`;
const warehouse=`TEST-3D-HTTP-WH-${suffix}`;
const batch=`TEST-3D-HTTP-BATCH-${suffix}`;
const productId="PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3";
let actorId=null,orderId=null,prId=null,poId=null,runId=null,driverId=null,vehicleId=null;
let counted=0;
function check(condition,label){assert(condition,label);counted++;console.log("PASS",label);}
const cookies=new Map();
const ssr=createServerClient(localUrl,anonKey,{cookies:{
 getAll(){return [...cookies.entries()].map(([name,value])=>({name,value}));},
 setAll(entries){for(const {name,value} of entries)cookies.set(name,value);},
}});
let cookieHeader="";
function sql(q){
 const p=spawnSync("docker",["exec","-i","supabase_db_AgroHub","psql","-X","-v","ON_ERROR_STOP=1",
 "-U","postgres","-d","postgres"],{input:q,encoding:"utf8",timeout:35000});
 if(p.status!==0)throw new Error(p.stderr||p.stdout);
}
async function api(path,method="GET",body,origin=baseUrl,authenticated=true){
 const response=await fetch(baseUrl+path,{
  method,headers:{
   ...(authenticated&&cookieHeader?{Cookie:cookieHeader}:{}),
   ...(method==="POST"?{"Content-Type":"application/json",Origin:origin}:{}),
  },...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"manual",
 });
 const result=await response.json().catch(()=>({}));
 return {status:response.status,result,cache:response.headers.get("cache-control")};
}
const action=(body)=>api("/api/bos/fulfillment","POST",body);
const date=(days)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
function ok(response,label){
 if(response.status!==200||!response.result.ok)throw new Error(label+": "+JSON.stringify(response.result));
 return response.result.result??response.result;
}
const unique=(name)=>name+"-"+suffix;
try{
 check((await api("/api/bos/fulfillment", "GET",undefined,baseUrl,false)).status===401,
  "Anonymous snapshot denied");
 const roles=await admin.from("roles").select("id").eq("name","Administrator").single();
 if(roles.error||!roles.data)throw new Error("Local Administrator role missing");
 const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
 if(created.error||!created.data?.user?.id)throw created.error??new Error("Cannot create local operator");
 actorId=created.data.user.id;
 const inserted=await admin.from("users").insert({
  id:actorId,email,full_name:"Phase 3D Local Operator",role_id:roles.data.id,
  status:"Active",department:"Operations",branch:"Nairobi Central Hub",
 });
 if(inserted.error)throw inserted.error;
 const signed=await browser.auth.signInWithPassword({email,password});
 if(signed.error||!signed.data.session)throw signed.error??new Error("Local login failed");
 const set=await ssr.auth.setSession({access_token:signed.data.session.access_token,
  refresh_token:signed.data.session.refresh_token});
 if(set.error)throw set.error;
 cookieHeader=[...cookies.entries()].map(([name,value])=>`${name}=${value}`).join("; ");
 check(cookieHeader.includes("auth-token"),"Authenticated SSR session issued");
 for (const route of ["/orders","/fulfillment","/deliveries","/finance","/invoices","/payments"]) {
  const page=await fetch(baseUrl+route,{headers:{Cookie:cookieHeader},redirect:"manual"});
  check(page.status===200 && !page.headers.get("location"),
   "Authenticated persistent workspace route loads: "+route);
  await page.text();
 }
 const original=await api("/api/bos/fulfillment");
 check(original.status===200&&original.result.ok,"Authenticated persisted snapshot available");
 check(original.cache?.includes("no-store"),"Fulfillment HTTP responses are private and non-cacheable");
 check((await api("/api/bos/fulfillment?runId=bad")).status===400,
  "Invalid run identifier rejected");
 check((await api("/api/bos/finance","POST",{action:"forge_invoice"})).status===400,
  "Invalid finance posting command rejected");
 check((await api("/api/bos/finance","POST",{
  action:"reconcile_payment",idempotencyKey:unique("csrf-finance"),
  paymentId:"00000000-0000-4000-8000-000000000001",
  bankStatementRef:"Test statement",
 },"https://attacker.example")).status===403,
  "Cross-origin finance mutation blocked");
 check((await action({action:"unknown",idempotencyKey:unique("invalid")})).status===400,
  "Invalid lifecycle action rejected");
 check((await api("/api/bos/fulfillment","POST",{
  action:"register_driver",idempotencyKey:unique("csrf"),fullName:"Blocked Driver",
  licenseNumber:unique("BLOCKED"),
 },"https://evil.example")).status===403,"Cross-origin mutation blocked");

 const addedWh=await admin.from("warehouses").insert({
  id:warehouse,code:"3DH"+suffix.slice(0,6),name:"Phase 3D Test Warehouse",
  zone_type:"Ambient",status:"Active",
 });
 if(addedWh.error)throw addedWh.error;
 const addedBatch=await admin.from("stock_batches").insert({
  id:batch,batch_number:batch,product_id:productId,warehouse_id:warehouse,
  bin_code:"A01",received_date:date(-1),expiry_date:date(30),
  available_qty:80,reserved_qty:0,unit_cost_kes:120,
  quality_status:"Approved",fefo_rank:1,
 });
 if(addedBatch.error)throw addedBatch.error;

 const createdOrder=ok(await action({
  action:"create_order",idempotencyKey:unique("order"),
  order:{customer_id:"CUS-201",status:"Confirmed",channel:"Institutional Contract",
   requested_delivery_date:date(4),delivery_address:"Nairobi, Kenya",
   lines:[{product_id:productId,quantity:380,unit_price_kes:150}]},
 }),"Create persisted customer order");
 orderId=createdOrder.orderId;
 const orderLineId=createdOrder.lines?.[0]?.id;
 check(Boolean(orderId&&orderLineId),"Order and line identifiers persisted");
 const orderReplay=ok(await action({
  action:"create_order",idempotencyKey:unique("order"),
  order:{customer_id:"CUS-201",status:"Confirmed",channel:"Institutional Contract",
   requested_delivery_date:date(4),delivery_address:"Nairobi, Kenya",
   lines:[{product_id:productId,quantity:380,unit_price_kes:150}]},
 }),"Replay same order");
 check(orderReplay.replayed===true&&orderReplay.orderId===orderId,"Customer order idempotency prevents duplicates");
 const orderSnapshot=(await api("/api/bos/fulfillment?orderId="+encodeURIComponent(orderId))).result;
 check(orderSnapshot.lines?.length===1&&Number(orderSnapshot.lines[0].orderedQty)===380,
  "Orders page uses persisted database order lines");

 const reserved=ok(await api("/api/bos/stock-allocation","POST",{
  action:"reserve",orderLineId,warehouseId:warehouse,quantity:80,allowPartial:false,
  idempotencyKey:unique("reserve"),
 }),"Warehouse reserve");
 check(Number(reserved.reservedQuantity)===80,"Warehouse reservation from verified physical stock");
 const picked=ok(await api("/api/bos/stock-allocation","POST",{
  action:"pick",reservationRequestId:reserved.reservationRequestId,quantity:80,
  idempotencyKey:unique("pick"),
 }),"Pick reserved warehouse stock");
 check(Number(picked.pickedQuantity)===80,"Warehouse pick transaction posted");

 const sourcingBefore=await api("/api/bos/fulfillment/sourcing?orderId="+orderId);
 check(sourcingBefore.status===200&&sourcingBefore.result.ok,
  "Authenticated source purchase data available to procurement manager");
 check(sourcingBefore.result.offerings?.some(o=>o.product_id===productId&&o.supplier_id==="SUP-0001"),
  "Live supplier offering is available to staff");
 const directPayload={
  action:"create_direct_pr",orderId,supplierId:"SUP-0001",expectedDate:date(2),
  lines:[{product_id:productId,quantity:300,unit_cost_kes:120,
   customer_order_line_id:orderLineId}],idempotencyKey:unique("direct-pr"),
 };
 const direct=ok(await api("/api/bos/fulfillment/sourcing","POST",directPayload),
  "Create direct PR through authenticated sourcing API");
 prId=direct.purchaseRequestId;poId=direct.purchaseOrderId;
 check(Boolean(prId&&poId),"Direct supplier PO recorded against customer order");
 const directReplay=ok(await api("/api/bos/fulfillment/sourcing","POST",directPayload),
  "Replay direct sourcing PR");
 check(directReplay.replayed===true&&directReplay.purchaseOrderId===poId,
  "Direct PR replay does not duplicate supplier commitment");
 const pol=await admin.from("purchase_order_lines").select("id").eq("purchase_order_id",poId).single();
 if(pol.error||!pol.data)throw pol.error??new Error("Direct PO line missing");
 const receivedPayload={
  action:"receive_direct_goods",purchaseOrderId:poId,receiptDate:date(0),
  receiptRef:unique("RECEIPT"),supplierInvoiceRef:unique("INVOICE"),
  idempotencyKey:unique("RECEIPT-ONCE"),
  lines:[{purchase_order_line_id:pol.data.id,quantity:300,unit_cost_kes:120}],
  dueDate:date(20),
 };
 const receipt=ok(await api("/api/bos/fulfillment/sourcing","POST",receivedPayload),
  "Verify direct collection through sourcing API");
 check(Boolean(receipt.receiptId),"Direct supplier receipt recorded without warehouse restock");
 const receiptReplay=ok(await api("/api/bos/fulfillment/sourcing","POST",receivedPayload),
  "Replay direct goods collection");
 check(receiptReplay.replayed===true&&receiptReplay.receiptId===receipt.receiptId,
  "Supplier receipt replay does not create another payable");
 const sourcingAfter=await api("/api/bos/fulfillment/sourcing?orderId="+orderId);
 check(sourcingAfter.result.purchaseOrders?.some(p=>p.id===poId),
  "Staff sourcing screen shows real direct supplier PO");
 check(sourcingAfter.result.receipts?.some(r=>r.purchase_order_line_id===pol.data.id),
  "Staff sourcing screen shows verified collected quantity");

 const sourced=(await api("/api/bos/fulfillment?orderId="+encodeURIComponent(orderId))).result;
 check(sourced.sources?.length===2,"Two fulfillment sources: warehouse and direct supplier");
 check(sourced.sources?.some(x=>x.sourceType==="Warehouse Pick"&&Number(x.sourceQty)===80),
  "Warehouse source attribution retains picked quantity");
 check(sourced.sources?.some(x=>x.sourceType==="Direct Supplier Collection"&&Number(x.sourceQty)===300),
  "Supplier source attribution retains collected quantity");
 check(Number(sourced.lines[0].unallocatedQty)===0,"No double counting: mixed order demand fully committed");

 const driver=ok(await action({
  action:"register_driver",fullName:"3D Test Operator Driver",
  licenseNumber:unique("TEST-3D-LIC"),idempotencyKey:unique("driver"),
 }),"Register driver");
 driverId=driver.driverId;
 check(Boolean(driverId),"Fleet driver persisted");
 const vehicle=ok(await action({
  action:"register_vehicle",registration:unique("TEST3DVEH"),
  capacityKg:400,idempotencyKey:unique("vehicle"),
 }),"Register vehicle");
 vehicleId=vehicle.vehicleId;
 check(Boolean(vehicleId),"Fleet vehicle persisted");

 const pack=ok(await action({action:"pack",orderId,
  lines:[{orderLineId,quantity:380}],idempotencyKey:unique("pack"),
 }),"Pack from source records");
 check(Boolean(pack.packId),"Packed exactly the verified sourced quantities");
 const invalidExtra=await action({action:"pack",orderId,
  lines:[{orderLineId,quantity:1}],idempotencyKey:unique("overpack")});
 check(invalidExtra.status===409,"Repeated packing cannot consume already packed goods");

 const scheduled=ok(await action({action:"schedule",driverId,vehicleId,deliveryDate:date(1),
  stops:[{packId:pack.packId,deliveryAddress:"Nairobi recipient address"}],
  idempotencyKey:unique("schedule"),
 }),"Schedule delivery");
 runId=scheduled.runId;
 check(Boolean(runId),"Delivery run persisted");
 const repeated=await action({action:"schedule",driverId,vehicleId,deliveryDate:date(1),
  stops:[{packId:pack.packId,deliveryAddress:"Nairobi recipient address"}],
  idempotencyKey:unique("duplicate-schedule")});
 check(repeated.status===409,"Duplicate packed-order scheduling rejected");

 const dispatched=ok(await action({action:"dispatch",runId,idempotencyKey:unique("dispatch")}),
  "Dispatch delivery run");
 check(dispatched.status==="Dispatched","Dispatch transitions persisted run and order");
 const afterDispatch=(await api("/api/bos/fulfillment?orderId="+encodeURIComponent(orderId)+"&runId="+runId)).result;
 check(afterDispatch.dispatchLines?.length===2,"Source-specific dispatch ledger has warehouse and supplier legs");
 check(afterDispatch.billingHandoffs?.length===0,"No billing handoff before verified POD");
 const stop=afterDispatch.stops[0];
 check(stop.status==="Dispatched","Delivery stop marked dispatched");

 const podLines=afterDispatch.dispatchLines.map(d=>{
  const isWarehouse=afterDispatch.sources.find(s=>s.id===d.sourceId)?.sourceType==="Warehouse Pick";
  return {dispatchLineId:d.id,receivedQty:Number(d.quantity),
   acceptedQty:Number(d.quantity)-(isWarehouse?10:5),rejectedQty:isWarehouse?10:5};
 });
 const recorded=ok(await action({action:"record_pod",stopId:stop.id,
  recipientName:"Test Warehouse Recipient",recipientRole:"Storekeeper",
  notes:"Customer inspected the delivered goods",lines:podLines,
  idempotencyKey:unique("pod"),
 }),"Record POD");
 check(recorded.status==="Submitted"&&recorded.hasDiscrepancies===true,
  "POD records quantity discrepancies, not accepted billing");
 const beforeVerify=await admin.from("customer_order_lines")
  .select("fulfilled_quantity").eq("id",orderLineId).single();
 check(Number(beforeVerify.data?.fulfilled_quantity)===0,
  "POD submission does not prematurely fulfill order");
 const noNotes=await action({action:"verify_pod",podId:recorded.podId,
  resolution:"Schedule Re-delivery",idempotencyKey:unique("verify-no-notes")});
 check(noNotes.status===409,"Discrepancies require written resolution");
 const verified=ok(await action({action:"verify_pod",podId:recorded.podId,
  resolution:"Schedule Re-delivery",resolutionNotes:"Fifteen units rejected as damaged",
  replacementDate:date(3),idempotencyKey:unique("verify"),
 }),"Verify POD and billing handoff");
 check(verified.status==="Verified"&&verified.orderStatus==="Partially Fulfilled",
  "Only accepted quantities move the order to Partially Fulfilled");
 check(Number(verified.billableTotalKes)===54750,
  "Customer accepted 365 units; only 365 billed");
 const final=(await api("/api/bos/fulfillment?orderId="+encodeURIComponent(orderId)+"&runId="+runId)).result;
 check(final.billingHandoffs?.length===1,"Exactly one verified-POD billing handoff");
 check(final.replacementCases?.length===1&&Number(final.replacementCases[0].requiredQty)===15,
  "Rejected fifteen units reopen sourcing through a replacement case");
 check(Number(final.lines[0].fulfilledQty)===365&&Number(final.lines[0].unallocatedQty)===15,
  "Demand correction: 365 fulfilled, 15 unallocated and no remaining source commitments");
 const duplicate=await action({action:"verify_pod",podId:recorded.podId,
  resolution:"Schedule Re-delivery",resolutionNotes:"Fifteen units rejected as damaged",
  replacementDate:date(3),idempotencyKey:unique("verify")});
 check(duplicate.status===200&&duplicate.result.result?.replayed===true,
  "Verification replay returns identical handoff without duplicating accepted quantities");
 const otherKey=await action({action:"verify_pod",podId:recorded.podId,
  resolution:"Schedule Re-delivery",resolutionNotes:"Fifteen units rejected as damaged",
  replacementDate:date(3),idempotencyKey:unique("verify-again")});
 check(otherKey.status===409,"New idempotency key cannot verify same POD twice");
 check(final.runs?.some(r=>r.id===runId&&r.status==="Completed"),
  "Delivery run complete only after POD verification");

 const financeBefore=await api("/api/bos/finance");
 check(financeBefore.status===200&&financeBefore.result.ok,
  "Authenticated finance snapshot available");
 check(financeBefore.result.readyHandoffs?.some(h=>
  h.orderId===orderId && Number(h.amountKes)===54750),
  "Only verified accepted delivery has a ready billing handoff");
 const handoffId=final.billingHandoffs[0].id;
 const invoiceFirst={action:"issue_invoice",handoffId,
  idempotencyKey:unique("invoice-a")};
 const invoiceCompeting={action:"issue_invoice",handoffId,
  idempotencyKey:unique("invoice-b")};
 const [issueA,issueB]=await Promise.all([
  api("/api/bos/finance","POST",invoiceFirst),
  api("/api/bos/finance","POST",invoiceCompeting),
 ]);
 check([issueA.status,issueB.status].sort().join(",")==="200,409",
  "Concurrent invoice issuers cannot post the same verified POD twice");
 const winner=issueA.status===200?issueA:issueB;
 const winnerPayload=issueA.status===200?invoiceFirst:invoiceCompeting;
 const inv=ok(winner,"Issue invoice from verified accepted source");
 const invoiceId=inv.invoiceId;
 check(Number(inv.amountKes)===54750&&inv.invoiceNumber?.startsWith("AD-INV-"),
  "Issued invoice has accepted quantity amount and server-assigned number");
 const issueReplay=ok(await api("/api/bos/finance","POST",winnerPayload),
  "Replay invoice issue request");
 check(issueReplay.replayed===true&&issueReplay.invoiceId===invoiceId,
  "Invoice issue retry returns same invoice, no duplicate");
 const invoiceDB=await admin.from("finance_customer_invoices")
  .select("id,handoff_id,subtotal_kes,balance_kes,due_date,payment_terms")
  .eq("order_id",orderId);
 check(!invoiceDB.error&&invoiceDB.data?.length===1,
  "Only one invoice row exists for accepted POD");
 const invoiceLinesDB=await admin.from("finance_customer_invoice_lines")
  .select("quantity,line_total_kes").eq("invoice_id",invoiceId);
 check(!invoiceLinesDB.error&&invoiceLinesDB.data?.length===2&&
  invoiceLinesDB.data.reduce((sum,l)=>sum+Number(l.line_total_kes),0)===54750,
  "Invoice line ledger exactly sums accepted source-specific billing");
 const receiptPayload={
  action:"record_customer_receipt",customerId:"CUS-201",
  reference:unique("MPESA-CASH-A"),paymentDate:date(0),
  method:"M-Pesa Paybill",amountKes:6000,
  allocations:[{invoiceId,amountKes:4000}],
  idempotencyKey:unique("customer-payment-a"),
 };
 const customerA=ok(await api("/api/bos/finance","POST",receiptPayload),
  "Record partial customer cash receipt");
 check(Number(customerA.unappliedKes)===2000&&Number(customerA.allocatedKes)===4000,
  "Receipt cash and invoice allocation remain distinct");
 const customerReplay=ok(await api("/api/bos/finance","POST",receiptPayload),
  "Replay customer cash");
 check(customerReplay.replayed===true&&customerReplay.paymentId===customerA.paymentId,
  "Customer cash replay does not duplicate posted cash");
 const cashDuplicate=await api("/api/bos/finance","POST",{
  ...receiptPayload,idempotencyKey:unique("cash-new-key"),
  reference:receiptPayload.reference.toLowerCase(),
 });
 check(cashDuplicate.status===409,"External cash reference is unique irrespective of case");
 const customerB=ok(await api("/api/bos/finance","POST",{
  action:"record_customer_receipt",customerId:"CUS-201",
  reference:unique("BANK-CASH-B"),paymentDate:date(0),
  method:"Bank EFT / RTGS",amountKes:50750,
  allocations:[{invoiceId,amountKes:50000}],
  idempotencyKey:unique("customer-payment-b"),
 }),"Record second customer cash receipt");
 check(Number(customerB.unappliedKes)===750,"Unapplied advance remains a customer credit");
 const cashApplied=ok(await api("/api/bos/finance","POST",{
  action:"allocate_payment",paymentId:customerA.paymentId,
  allocations:[{invoiceId,amountKes:750}],
  idempotencyKey:unique("customer-allocation"),
 }),"Later allocation of prior customer receipt");
 check(Number(cashApplied.unappliedKes)===1250,
  "Allocation transfers existing cash without posting new receipt");
 const paidInvoice=await admin.from("finance_customer_invoices")
  .select("status,balance_kes,paid_amount_kes").eq("id",invoiceId).single();
 check(paidInvoice.data?.status==="Paid"&&Number(paidInvoice.data.balance_kes)===0&&
  Number(paidInvoice.data.paid_amount_kes)===54750,
  "Customer invoice paid exactly once");
 const badOverAllocation=await api("/api/bos/finance","POST",{
  action:"allocate_payment",paymentId:customerB.paymentId,
  allocations:[{invoiceId,amountKes:1}],
  idempotencyKey:unique("paid-invoice-overalloc"),
 });
 check(badOverAllocation.status===409,"Cannot overallocate an already settled invoice");
 const supplierPayable=await admin.from("supplier_payables")
  .select("id,balance_kes,supplier_id").eq("purchase_order_id",poId).single();
 if(supplierPayable.error||!supplierPayable.data)throw supplierPayable.error??new Error("Supplier payable missing");
 check(Number(supplierPayable.data.balance_kes)===36000,
  "Supplier receipt obligation is KES 36,000, not a new invented payable");
 const payoutA=ok(await api("/api/bos/finance","POST",{
  action:"record_supplier_disbursement",supplierId:"SUP-0001",
  reference:unique("SUP-TRANSFER-A"),paymentDate:date(0),
  method:"Bank EFT / RTGS",amountKes:5000,
  allocations:[{payableId:supplierPayable.data.id,amountKes:3000}],
  idempotencyKey:unique("supplier-payment-a"),
 }),"Record supplier payout and partial payable allocation");
 check(Number(payoutA.unappliedKes)===2000,
  "Supplier cash and payable allocation remain separate");
 ok(await api("/api/bos/finance","POST",{
  action:"allocate_payment",paymentId:payoutA.paymentId,
  allocations:[{payableId:supplierPayable.data.id,amountKes:2000}],
  idempotencyKey:unique("supplier-allocation"),
 }),"Apply remaining first supplier payout");
 const payoutB=ok(await api("/api/bos/finance","POST",{
  action:"record_supplier_disbursement",supplierId:"SUP-0001",
  reference:unique("SUP-TRANSFER-B"),paymentDate:date(0),
  method:"Bank EFT / RTGS",amountKes:31000,
  allocations:[{payableId:supplierPayable.data.id,amountKes:31000}],
  idempotencyKey:unique("supplier-payment-b"),
 }),"Pay final supplier payable balance");
 check(Number(payoutB.unappliedKes)===0,"Second supplier transfer fully allocated");
 const payablePaid=await admin.from("supplier_payables")
  .select("status,paid_amount_kes,balance_kes").eq("id",supplierPayable.data.id).single();
 check(payablePaid.data?.status==="Paid"&&Number(payablePaid.data.balance_kes)===0&&
  Number(payablePaid.data.paid_amount_kes)===36000,
  "Supplier obligation paid exactly once from recorded transfers");
 const reconciled=ok(await api("/api/bos/finance","POST",{
  action:"reconcile_payment",paymentId:customerA.paymentId,
  bankStatementRef:unique("SETTLEMENT-2026"),notes:"Matched external daily settlement",
  idempotencyKey:unique("reconcile-a"),
 }),"Reconcile customer transaction");
 check(reconciled.status==="Reconciled","External statement reconciliation persisted");
 const duplicateReconciliation=await api("/api/bos/finance","POST",{
  action:"reconcile_payment",paymentId:customerA.paymentId,
  bankStatementRef:unique("SETTLEMENT-DUP"),
  idempotencyKey:unique("reconcile-b"),
 });
 check(duplicateReconciliation.status===409,
  "Cannot reconcile a transaction twice under another key");
 const statement=await api("/api/bos/finance/statement?"+
  new URLSearchParams({customerId:"CUS-201",from:date(-1),to:date(0)}));
 check(statement.status===200&&statement.result.ok,
  "Customer statement available to authenticated Finance reader");
 check(Number(statement.result.closingBalanceKes)===-2000,
  "Statement net credit captures unapplied cash without double counting");
 check(statement.result.entries?.length===3,
  "Statement contains one invoice and two actual cash receipts");
 const financeAfter=(await api("/api/bos/finance")).result;
 check(financeAfter.readyHandoffs?.every(h=>h.handoffId!==handoffId),
  "Invoiced handoff leaves verified-ready billing queue");
 check(Number(financeAfter.summary.totalReceivablesKes)===0&&
  Number(financeAfter.summary.unappliedCustomerCashKes)===2000&&
  Number(financeAfter.summary.supplierPayablesKes)===0,
  "Financial balances reconcile with invoice, cash and payable ledgers");
 const viewer=await admin.from("roles").select("id").eq("name","Viewer").single();
 if(viewer.error||!viewer.data)throw viewer.error??new Error("Viewer role fixture missing");
 await admin.from("users").update({role_id:viewer.data.id}).eq("id",actorId);
 const viewerSnapshot=await api("/api/bos/finance");
 check(viewerSnapshot.status===200&&viewerSnapshot.result.ok&&
  viewerSnapshot.result.capabilities.canIssueInvoice===false,
  "Read-only finance Viewer sees ledger without mutation rights");
 const viewerMutation=await api("/api/bos/finance","POST",{
  action:"record_customer_receipt",customerId:"CUS-201",
  reference:unique("VIEWER-BLOCKED"),paymentDate:date(0),
  method:"Cash",amountKes:10,idempotencyKey:unique("viewer-blocked"),
 });
 check(viewerMutation.status===403,"Read-only viewer cannot post money");
 await admin.from("users").update({role_id:roles.data.id}).eq("id",actorId);
 console.log(`FINAL: ${counted} authenticated finance and fulfillment HTTP checks passed.`);
} finally{
 const quote=v=>"'"+String(v).replaceAll("'","''")+"'";
 const idOrder=orderId?quote(orderId):"'NO-ORDER'";
 const idPR=prId?quote(prId):"'NO-PR'";
 const idPO=poId?quote(poId):"'NO-PO'";
 const idRun=runId?quote(runId):"'00000000-0000-4000-8000-000000000000'";
 try{
 sql(`begin;
  delete from public.finance_payment_allocations where payment_id in
   (select id from public.finance_payments where recorded_by=${actorId?quote(actorId):"'00000000-0000-4000-8000-000000000000'"});
  delete from public.finance_payments where recorded_by=${actorId?quote(actorId):"'00000000-0000-4000-8000-000000000000'"};
  delete from public.finance_customer_invoice_lines where invoice_id in
   (select id from public.finance_customer_invoices where order_id=${idOrder});
  delete from public.finance_customer_invoices where order_id=${idOrder};
  delete from public.finance_operation_requests where actor_id=${actorId?quote(actorId):"'00000000-0000-4000-8000-000000000000'"};
  delete from public.delivery_billing_handoff_lines where handoff_id in
   (select id from public.delivery_billing_handoffs where order_id=${idOrder});
  delete from public.delivery_billing_handoffs where order_id=${idOrder};
  delete from public.delivery_replacement_cases where order_id=${idOrder};
  delete from public.delivery_pod_lines where pod_id in
   (select id from public.delivery_pods where order_id=${idOrder});
  delete from public.delivery_pods where order_id=${idOrder};
  delete from public.delivery_dispatch_lines where stop_id in
   (select id from public.delivery_run_stops where order_id=${idOrder});
  delete from public.delivery_run_stops where order_id=${idOrder};
  delete from public.delivery_runs where id=${idRun};
  delete from public.fulfillment_pack_lines where pack_id in
   (select id from public.fulfillment_packs where order_id=${idOrder});
  delete from public.fulfillment_packs where order_id=${idOrder};
  delete from public.fulfillment_sources where order_id=${idOrder};
  delete from public.stock_picking_lines where picking_request_id in
   (select id from public.stock_picking_requests where order_line_id in
    (select id from public.customer_order_lines where order_id=${idOrder}));
  delete from public.stock_movements where reference_type='Stock Picking' and reference_id in
   (select id::text from public.stock_picking_requests where order_line_id in
    (select id from public.customer_order_lines where order_id=${idOrder}));
  delete from public.stock_picking_requests where order_line_id in
   (select id from public.customer_order_lines where order_id=${idOrder});
  delete from public.stock_reservations where order_id=${idOrder};
  delete from public.stock_reservation_requests where order_line_id in
   (select id from public.customer_order_lines where order_id=${idOrder});
  delete from public.supplier_payable_lines where goods_receipt_line_id in
   (select id from public.goods_receipt_lines where purchase_order_line_id in
     (select id from public.purchase_order_lines where purchase_order_id=${idPO}));
  delete from public.supplier_payables where purchase_order_id=${idPO};
  delete from public.goods_receipt_lines where purchase_order_line_id in
   (select id from public.purchase_order_lines where purchase_order_id=${idPO});
  delete from public.goods_receipts where purchase_order_id=${idPO};
  delete from public.supplier_invoices where invoice_ref=${quote(unique("INVOICE"))};
  delete from public.purchase_order_lines where purchase_order_id=${idPO};
  delete from public.purchase_orders where id=${idPO};
  delete from public.purchase_request_lines where purchase_request_id=${idPR};
  delete from public.procurement_approval_events where purchase_request_id=${idPR};
  delete from public.purchase_requests where id=${idPR};
  delete from public.audit_logs where actor_id=${actorId?quote(actorId):"'NO-USER'"};
  delete from public.fulfillment_operation_requests where actor_id=${actorId?quote(actorId):"'00000000-0000-4000-8000-000000000000'"};
  delete from public.customer_order_lines where order_id=${idOrder};
  delete from public.orders where id=${idOrder};
  delete from public.stock_batches where id=${quote(batch)};
  delete from public.warehouses where id=${quote(warehouse)};
  delete from public.fleet_drivers where id=${driverId?quote(driverId):"'00000000-0000-4000-8000-000000000000'"};
  delete from public.fleet_vehicles where id=${vehicleId?quote(vehicleId):"'00000000-0000-4000-8000-000000000000'"};
  ${actorId?`delete from public.users where id=${quote(actorId)};`:""}
  commit;`);
 }catch(e){console.error("Local fixture cleanup failed:",e instanceof Error?e.message:e);throw e;}
 if(actorId){
  const deleted=await admin.auth.admin.deleteUser(actorId);
  if(deleted.error)throw deleted.error;
 }
 console.log("Phase 3E local HTTP fixtures cleaned.");
}

[executed on device: HOME-DEVICE (9c1af46d-36e2-4bff-89e5-e4771df56600)]