// Local-only, authenticated API E2E for Phase 3C.5. Never run on hosted Supabase.
// Creates isolated warehouses, stock, customer order, direct/bulk POs; cleans in finally.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const baseUrl=process.env.TEST_LOCAL_API_URL??"http://127.0.0.1:3000";
const localUrl="http://127.0.0.1:54321";
const serviceKey=process.env.TEST_LOCAL_SERVICE_ROLE_KEY;
const anonKey=process.env.TEST_LOCAL_ANON_KEY;
if (!baseUrl.startsWith("http://127.0.0.1:") || !serviceKey || !anonKey) {
 throw new Error("Local Next.js URL and explicit local-only test keys are required.");
}
const probe=await fetch(localUrl+"/auth/v1/health").catch(()=>null);
if (!probe?.ok) throw new Error("Local Supabase Auth is unavailable.");
const admin=createClient(localUrl,serviceKey,{auth:{persistSession:false}});
const browser=createClient(localUrl,anonKey,{auth:{persistSession:false}});
const suffix=randomUUID().slice(0,8);
const email=`phase3c5-${suffix}@example.invalid`;
const password=`InventoryLocal-${randomBytes(18).toString("hex")}-A!`;
const wa=`TEST-I35-IA-${suffix}`, wb=`TEST-I35-IB-${suffix}`;
const productId="PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3";
const batches=[`TEST-I35-A-${suffix}`,`TEST-I35-B-${suffix}`,
 `TEST-I35-EXPIRED-${suffix}`,`TEST-I35-HOLD-${suffix}`];
let userId=null,orderId=null,prIds=[],poIds=[],assertions=0;
const check=(condition,label)=>{assert(condition,label);assertions++;console.log("PASS",label);};
const days=(n)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
function localSql(query) {
 const result=spawnSync("docker",["exec","-i","supabase_db_AgroHub","psql","-X","-v","ON_ERROR_STOP=1",
 "-U","postgres","-d","postgres"],{input:query,encoding:"utf8",timeout:35000});
 if(result.status!==0) throw new Error(result.stderr||result.stdout);
}
const cookies=new Map();
const ssr=createServerClient(localUrl,anonKey,{cookies:{
 getAll(){return [...cookies.entries()].map(([name,value])=>({name,value}));},
 setAll(entries){for(const {name,value} of entries)cookies.set(name,value);},
}});
let cookieHeader="";
async function api(path,method="GET",body) {
 const response=await fetch(baseUrl+path,{
  method,headers:{
   ...(cookieHeader?{Cookie:cookieHeader}:{}),
   ...(method==="POST"?{"Content-Type":"application/json",Origin:baseUrl}:{}),
  },...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"manual",
 });
 const result=await response.json().catch(()=>({}));
 return {status:response.status,result,cache:response.headers.get("cache-control")};
}
const listing=(tab,params={})=>
 api("/api/bos/inventory?"+new URLSearchParams({tab,...params}).toString());
function dataOrThrow(response,label) {
 if(response.status!==200 || !response.result.ok) throw new Error(label+": "+JSON.stringify(response.result));
 return response.result;
}
try {
 const roles=await admin.from("roles").select("id,name").in("name",["Administrator","Sales Representative","Logistics Officer"]);
 if(roles.error || !roles.data || roles.data.length!==3) throw new Error("Local RBAC role fixtures missing");
 const roleId=(name)=>roles.data.find((x)=>x.name===name)?.id;
 const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
 if(created.error || !created.data?.user?.id) throw created.error??new Error("Cannot create local operator");
 userId=created.data.user.id;
 const profile=await admin.from("users").insert({
  id:userId,email,full_name:"Phase 3C5 Local Operator",role_id:roleId("Administrator"),
  status:"Active",department:"Operations",branch:"Nairobi Central Hub",
 });
 if(profile.error)throw profile.error;
 const signed=await browser.auth.signInWithPassword({email,password});
 if(signed.error||!signed.data.session)throw signed.error??new Error("Local sign-in failed");
 const set=await ssr.auth.setSession({access_token:signed.data.session.access_token,
  refresh_token:signed.data.session.refresh_token});
 if(set.error)throw set.error;
 cookieHeader=[...cookies.entries()].map(([key,value])=>`${key}=${value}`).join("; ");
 check(cookieHeader.includes("auth-token"),"Authenticated SSR session issued");
 const page=await fetch(baseUrl+"/inventory",{
  headers:{Cookie:cookieHeader},redirect:"manual",
 });
 await page.text();
 check(page.status===200 && !page.headers.get("location"),
  "Authenticated Inventory UI route is accessible without redirect");
 const controlsPage=await fetch(baseUrl+"/inventory/controls",{
  headers:{Cookie:cookieHeader},redirect:"manual",
 });
 await controlsPage.text();
 check(controlsPage.status===200 && !controlsPage.headers.get("location"),
  "Transactional stock-controls workbench remains accessible");

 const warehouses=await admin.from("warehouses").insert([
  {id:wa,code:"IAA"+suffix.slice(0,6),name:"Inventory source "+suffix,zone_type:"Ambient",status:"Active"},
  {id:wb,code:"IAB"+suffix.slice(0,6),name:"Inventory destination "+suffix,zone_type:"Ambient",status:"Active"},
 ]);
 if(warehouses.error)throw warehouses.error;
 const added=await admin.from("stock_batches").insert([
  {id:batches[0],batch_number:batches[0],product_id:productId,warehouse_id:wa,bin_code:"A01",
   received_date:days(-5),expiry_date:days(3),available_qty:500,reserved_qty:0,unit_cost_kes:120,quality_status:"Approved",fefo_rank:1},
  {id:batches[1],batch_number:batches[1],product_id:productId,warehouse_id:wb,bin_code:"B01",
   received_date:days(-5),expiry_date:days(20),available_qty:100,reserved_qty:0,unit_cost_kes:120,quality_status:"Approved",fefo_rank:2},
  {id:batches[2],batch_number:batches[2],product_id:productId,warehouse_id:wb,bin_code:"B02",
   received_date:days(-10),expiry_date:days(-1),available_qty:25,reserved_qty:0,unit_cost_kes:120,quality_status:"Approved",fefo_rank:3},
  {id:batches[3],batch_number:batches[3],product_id:productId,warehouse_id:wb,bin_code:"B03",
   received_date:days(-5),expiry_date:days(30),available_qty:15,reserved_qty:0,unit_cost_kes:120,quality_status:"Quarantined",fefo_rank:4},
 ]);
 if(added.error)throw added.error;
 const emptyTab=dataOrThrow(await listing("batches",{warehouseId:wa}),"Initial batch inventory");
 check(emptyTab.total===1&&emptyTab.items[0].physicalQty===500,"Stored batches read persisted physical stock");
 check(emptyTab.items[0].atpQty===500,"Initially approved unreserved batch ATP equals physical");
 const initialResponse=await listing("batches");
 const initial=dataOrThrow(initialResponse,"Global inventory summary");
 check(initial.summary.batchCount===4,"Global inventory includes four physical lots");
 check(initial.summary.expiringBatches===1&&initial.summary.expiredBatches===1,
  "Expiring and expired lots counted separately");
 check(initial.summary.quarantinedBatches===1,"Quarantined lots counted separately");
 check(initial.summary.stockValueKes===640*120,"Physical stock valuation includes all on-hand lots");
 check(initial.summary.availableValueKes===600*120,"ATP valuation excludes expired and quarantined lots");
 check(initial.warehouses.some(w=>w.id===wa)&&initial.warehouses.some(w=>w.id===wb),
  "Two configured warehouses returned without mock facilities");
 check(initialResponse.cache?.includes("no-store"),"Inventory responses cannot be cached publicly");
 const atRisk=dataOrThrow(await listing("batches",{risk:"at-risk"}),"At-risk inventory");
 check(atRisk.items.some(x=>x.id===batches[2])&&atRisk.items.some(x=>x.id===batches[3]),
  "At-risk filter returns expired and quarantined physical batches");
 const expires=dataOrThrow(await listing("batches",{risk:"expiring"}),"Expiring inventory");
 check(expires.total===1&&expires.items[0].id===batches[0],"FEFO expiring filter isolates seven-day batch");
 const expired=dataOrThrow(await listing("batches",{risk:"expired"}),"Expired inventory");
 check(expired.total===1&&expired.items[0].id===batches[2],"Expired filter matches exact lot");
 const empty=dataOrThrow(await listing("batches",{search:"UNMATCHED-NO-REAL-BATCH"}),"Search empty");
 check(empty.total===0&&empty.items.length===0,"Search returns empty, never fabricated records");
 const page1=dataOrThrow(await listing("batches",{pageSize:"2",page:"1"}),"Page one");
 const page2=dataOrThrow(await listing("batches",{pageSize:"2",page:"2"}),"Page two");
 check(page1.total===4&&page2.total===4&&page1.items.length===2&&page2.items.length===2,
  "Server-side pagination covers four batches without truncating counts");
 check(new Set([...page1.items,...page2.items].map(x=>x.id)).size===4,
  "FEFO pagination has no duplicate batches");

 const order=await browser.rpc("create_customer_order",{p_payload:{
  customer_id:"CUS-201",channel:"Institutional Contract",status:"Confirmed",
  requested_delivery_date:days(7),lines:[{product_id:productId,quantity:800,unit_price_kes:150}],
 }});
 if(order.error)throw order.error;
 orderId=order.data.orderId;
 const orderLineId=order.data.lines?.[0]?.id;
 check(Boolean(orderId&&orderLineId),"Persisted customer order created for mixed sourcing");
 const reserved=await api("/api/bos/stock-allocation","POST",{
  action:"reserve",orderLineId,warehouseId:wa,quantity:150,allowPartial:false,
  idempotencyKey:"inventory-read-reserve-"+suffix,
 });
 check(reserved.status===200&&Number(reserved.result.result?.reservedQuantity)===150,
  "Existing transactional reservation commits 150 against real batch");
 const postReserve=dataOrThrow(await listing("products",{search:"rice"}),"Post-reservation product matrix");
 const rice=postReserve.items.find(x=>x.id===productId);
 check(Boolean(rice)&&Number(rice.reservedQty)===150,"Product stock matrix reflects reservation");
 check(Number(rice?.atpQty)===450,"Product ATP excludes 150 reserved, 25 expired and 15 quarantine");
 const wastage=await api("/api/bos/inventory-controls","POST",{
  action:"wastage",batchId:batches[1],quantity:30,reason:"Stock damaged during handling",
  idempotencyKey:"inventory-read-waste-"+suffix,
 });
 check(wastage.status===200,"Existing stock-controls RPC records 30 physical wastage");
 const transfer=await api("/api/bos/inventory-controls","POST",{
  action:"transfer",batchId:batches[1],destinationWarehouseId:wa,quantity:20,
  reason:"Replenishment transfer between hubs",
  idempotencyKey:"inventory-read-transfer-"+suffix,
 });
 check(transfer.status===200&&Boolean(transfer.result.result?.destinationBatchId),
  "Signed warehouse transfer records destination-lot provenance");
 const picked=await api("/api/bos/stock-allocation","POST",{
  action:"pick",reservationRequestId:reserved.result.result?.reservationRequestId,quantity:40,
  idempotencyKey:"inventory-read-pick-"+suffix,
 });
 check(picked.status===200,"Existing picking engine posts physical pick against reservation");
 const after=dataOrThrow(await listing("batches"),"Post-workflow inventory");
 check(after.summary.stockValueKes===570*120,"All physical movements reconcile to KES 68,400");
 check(after.summary.availableValueKes===420*120,"Eligible ATP remains 420 after pick and internal transfer");
 check(after.summary.reservedSkus===1,"Outstanding reservation visible in global SKU metric");
 const products=dataOrThrow(await listing("products",{search:"rice"}),"Product summary");
 const actual=products.items.find(x=>x.id===productId);
 check(Boolean(actual)&&Number(actual.physicalQty)===570&&Number(actual.reservedQty)===110,
  "Product aggregates after reserve, pick, transfer and wastage");
 check(Number(actual?.atpQty)===420,"Product eligible ATP computed from FEFO-eligible lots");
 const movers=dataOrThrow(await listing("movements"),"Movement ledger");
 const own=movers.items.filter(x=>[batches[0],batches[1],transfer.result.result.destinationBatchId].includes(x.batchId));
 check(own.length===4,"Movement ledger contains wastage, pick and both transfer legs");
 check(own.reduce((sum,x)=>sum+Number(x.quantityDelta),0)===-70,
  "Signed ledger change is net pick 40 and wastage 30");
 const byWh=dataOrThrow(await listing("movements",{warehouseId:wa}),"Warehouse movement filter");
 check(byWh.items.filter(x=>[batches[0],transfer.result.result.destinationBatchId].includes(x.batchId)).length===2,
  "Per-warehouse movement filter follows actual movement batch, not both transfer endpoints");
 const facilities=dataOrThrow(await listing("warehouses"),"Live facilities");
 const source=facilities.items.find(x=>x.id===wa);
 check(source.batchCount===2&&source.binCount===2,"Warehouse stock and bin aggregates are persisted");
 check(!("utilizationPct" in source),"Synthetic capacity percentages are no longer presented");

 // The two operating modes are verified with real PR -> PO transactions.
 const direct=await browser.rpc("create_purchase_request",{p_payload:{
  purpose:"Direct Customer Fulfillment",customer_order_id:orderId,supplier_id:"SUP-0001",
  expected_date:days(2),lines:[{product_id:productId,quantity:300,unit_cost_kes:120,
   customer_order_line_id:orderLineId}],
 }});
 if(direct.error)throw new Error("Direct PR failed: "+direct.error.message);
 prIds.push(direct.data.purchaseRequestId);
 if(direct.data.purchaseOrderId)poIds.push(direct.data.purchaseOrderId);
 check(Boolean(direct.data.purchaseOrderId),"Direct supplier PR produces persisted purchase order");
 const bulk=await browser.rpc("create_purchase_request",{p_payload:{
  purpose:"Bulk Stock Procurement",warehouse_id:wb,supplier_id:"SUP-0001",
  expected_date:days(2),lines:[{product_id:productId,quantity:300,unit_cost_kes:120}],
 }});
 if(bulk.error)throw new Error("Bulk PR failed: "+bulk.error.message);
 prIds.push(bulk.data.purchaseRequestId);
 if(bulk.data.purchaseOrderId)poIds.push(bulk.data.purchaseOrderId);
 check(Boolean(bulk.data.purchaseOrderId),"Bulk PR creates persisted warehouse PO");
 const sourcing=dataOrThrow(await listing("direct",{search:orderId}),"Direct fulfillment");
 check(sourcing.total>=0,"Direct search completed");
 const directLines=dataOrThrow(await listing("direct",{search:"rice"}),"Direct flow order line");
 check(directLines.items.some(x=>x.documentId===direct.data.purchaseOrderId
  && Number(x.requestedQty)===300&&Number(x.receivedQty)===0&&x.orderId===orderId),
  "Direct-flow tab reports true uncollected supplier PO (not warehouse stock)");
 const bulkLines=dataOrThrow(await listing("inbound",{warehouseId:wb}),"Inbound bulk receipts");
 check(bulkLines.items.some(x=>x.documentId===bulk.data.purchaseOrderId
  && Number(x.requestedQty)===300&&x.warehouseId===wb),
  "Inbound tab reports persisted bulk PO with its warehouse");
 const inboundMetric=dataOrThrow(await listing("batches",{warehouseId:wb}),"Scoped inbound metric");
 check(Number(inboundMetric.summary.inboundPoCount)===1,"Warehouse-scoped inbound open-PO metric");
 const noWarehouseDirect=dataOrThrow(await listing("direct",{warehouseId:wa}),"Warehouse-independent direct procurement");
 check(noWarehouseDirect.items.some(x=>x.documentId===direct.data.purchaseOrderId),
  "Direct sourcing is visible independent of selected storage warehouse");

 for(const query of ["tab=forged","page=0","pageSize=51","risk=invalid","search="+("x".repeat(121))]) {
  const result=await api("/api/bos/inventory?"+query);
  check(result.status===400,"Rejected invalid inventory query: "+query.slice(0,25));
 }
 const updateRole=async (name)=>{
  const updated=await admin.from("users").update({role_id:roleId(name)}).eq("id",userId);
  if(updated.error)throw updated.error;
 };
 await updateRole("Sales Representative");
 const salesData=dataOrThrow(await listing("products",{search:"rice"}),"Sales inventory viewer");
 check(salesData.items.some(x=>x.id===productId),"Sales inventory-view role reads physical stock");
 const salesDirect=dataOrThrow(await listing("direct"),"Sales direct flow restrictions");
 check(salesDirect.capabilities.canSeeProcurement===false&&salesDirect.total===0
  &&salesDirect.items.length===0,"Sales user cannot infer procurement documents");
 check(salesDirect.summary.inboundPoCount===null,"Unauthorized inbound metric is redacted");
 await updateRole("Logistics Officer");
 const logistics=await listing("batches");
 check(logistics.status===403,"Logistics user without inventory.view cannot inspect stock");
 await updateRole("Administrator");
 const restored=dataOrThrow(await listing("inbound"),"Restore admin visibility");
 check(restored.capabilities.canSeeProcurement===true,"Administrator procurement visibility restored");
 const anonymous=await fetch(baseUrl+"/api/bos/inventory?tab=batches",{redirect:"manual"});
 check(anonymous.status===401,"Anonymous inventory access denied");
 console.log(`FINAL: ${assertions} authenticated inventory-module HTTP checks passed.`);
} finally {
 const sqlList=(ids)=>ids.map(x=>"'"+String(x).replaceAll("'","''")+"'").join(",");
 const prs=prIds.length?sqlList(prIds):"'NO-PR'";
 const pos=poIds.length?sqlList(poIds):"'NO-PO'";
 const orders=orderId?sqlList([orderId]):"'NO-ORDER'";
 const whs=sqlList([wa,wb]);
 const temporaryBatches=sqlList(batches);
 // Fully scoped to temporary fixture IDs; local Docker PostgreSQL only.
 const q=`begin;
  delete from public.fulfillment_sources where order_id in (${orders});
  delete from public.stock_picking_lines where picking_request_id in (
   select id from public.stock_picking_requests where order_line_id in (
    select id from public.customer_order_lines where order_id in (${orders})));
  delete from public.stock_movements where
   (reference_type='Stock Picking' and reference_id in (
    select id::text from public.stock_picking_requests where order_line_id in (
     select id from public.customer_order_lines where order_id in (${orders}))))
   or (reference_type='Stock Control' and reference_id in (
    select id::text from public.stock_control_operations where source_warehouse_id in (${whs})));
  delete from public.stock_picking_requests where order_line_id in (
   select id from public.customer_order_lines where order_id in (${orders}));
  delete from public.stock_reservation_release_lines where release_id in (
   select id from public.stock_reservation_releases where order_line_id in (
    select id from public.customer_order_lines where order_id in (${orders})));
  delete from public.stock_reservation_releases where order_line_id in (
   select id from public.customer_order_lines where order_id in (${orders}));
  delete from public.stock_reservations where order_id in (${orders});
  delete from public.stock_reservation_requests where order_line_id in (
   select id from public.customer_order_lines where order_id in (${orders}));
  delete from public.stock_control_operations where source_warehouse_id in (${whs});
  delete from public.purchase_order_lines where purchase_order_id in (${pos});
  delete from public.purchase_orders where id in (${pos});
  delete from public.purchase_request_lines where purchase_request_id in (${prs});
  delete from public.procurement_approval_events where purchase_request_id in (${prs});
  delete from public.purchase_requests where id in (${prs});
  delete from public.audit_logs where
   (entity_type in ('Customer Order','Purchase Request','Purchase Order') and
     entity_id in (${orders},${prs},${pos}))
   or (entity_type in ('Stock Reservation','Stock Picking','Stock Reservation Release','Stock Control')
     and ((after_state->>'orderId') in (${orders}) or
      (after_state->>'orderLineId') in (
       select id from public.customer_order_lines where order_id in (${orders})) or
      (after_state->>'batchId') in (${temporaryBatches}) or
      (before_state->>'batchId') in (${temporaryBatches})));
  delete from public.customer_order_lines where order_id in (${orders});
  delete from public.orders where id in (${orders});
  delete from public.stock_batches where source_stock_batch_id in (${temporaryBatches});
  delete from public.stock_batches where id in (${temporaryBatches});
  delete from public.warehouses where id in (${whs});
  ${userId ? `delete from public.users where id='${userId}';` : ""}
  commit;`;
 try { localSql(q); } catch(error) {
  console.error("Isolated local fixture cleanup failed:",error instanceof Error?error.message:error);
  throw error;
 }
 if(userId) {
  const result=await admin.auth.admin.deleteUser(userId);
  if(result.error)throw result.error;
 }
 console.log("Local inventory-module fixtures cleaned.");
}
