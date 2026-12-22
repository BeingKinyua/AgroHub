// Run ONLY against 127.0.0.1 local Supabase and Next.js; creates and cleans up fixture.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const baseUrl=process.env.TEST_LOCAL_API_URL ?? "http://127.0.0.1:3000";
const supabaseUrl="http://127.0.0.1:54321";
const serviceKey=process.env.TEST_LOCAL_SERVICE_ROLE_KEY;
const anonKey=process.env.TEST_LOCAL_ANON_KEY;
if (!baseUrl.startsWith("http://127.0.0.1:") || !serviceKey || !anonKey) {
  throw new Error("Local Next.js origin and explicit local-only Supabase keys required.");
}
const probe=await fetch(supabaseUrl+"/auth/v1/health").catch(()=>null);
if (!probe?.ok) throw new Error("Local Supabase Auth is not healthy.");
const admin=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false}});
const browser=createClient(supabaseUrl,anonKey,{auth:{persistSession:false}});
const suffix=randomUUID().slice(0,8);
const email=`phase3c4-${suffix}@example.invalid`;
const password=`LocalControl-${randomBytes(18).toString("hex")}-A!`;
const wa=`TEST-CTL-HTTP-A-${suffix}`;
const wb=`TEST-CTL-HTTP-B-${suffix}`;
const batch=`TEST-CTL-HTTP-BATCH-${suffix}`;
const product="PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3";
let userId=null,orderId=null,assertions=0;
const check=(condition,label)=>{assert(condition,label);assertions++;console.log("PASS",label);};
function sql(query) {
 const result=spawnSync("docker",["exec","-i","supabase_db_AgroHub","psql","-X","-v","ON_ERROR_STOP=1",
   "-U","postgres","-d","postgres"],{input:query,encoding:"utf8",timeout:35000});
 if(result.status!==0) throw new Error(result.stderr||result.stdout);
}
const cookies=new Map();
const ssr=createServerClient(supabaseUrl,anonKey,{
 cookies:{
  getAll(){return [...cookies.entries()].map(([name,value])=>({name,value}));},
  setAll(entries){for(const {name,value} of entries)cookies.set(name,value);},
 },
});
let cookieHeader="";
async function api(method,path,body,origin=baseUrl) {
 const response=await fetch(baseUrl+path,{
  method,headers:{
   ...(cookieHeader?{Cookie:cookieHeader}:{}),
   ...(method==="POST"?{"Content-Type":"application/json",Origin:origin}:{}),
  },...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"manual",
 });
 const result=await response.json().catch(()=>({}));
 return {status:response.status,result};
}
function payload(action,fields,key) {
 return {action,batchId:batch,reason:"Verified physical stock control operation",
  idempotencyKey:key,...fields};
}
try {
 const roles=await admin.from("roles").select("id").eq("name","Administrator").single();
 if(roles.error || !roles.data?.id) throw new Error("Admin role fixture unavailable.");
 const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
 if(created.error || !created.data?.user?.id) throw created.error??new Error("Cannot create local operator");
 userId=created.data.user.id;
 const profile=await admin.from("users").insert({
  id:userId,email,full_name:"Phase 3C4 Test Operator",role_id:roles.data.id,
  status:"Active",department:"Operations",branch:"Nairobi Central Hub",
 });
 if(profile.error)throw profile.error;
 const signed=await browser.auth.signInWithPassword({email,password});
 if(signed.error || !signed.data.session)throw signed.error??new Error("Auth failed");
 const set=await ssr.auth.setSession({access_token:signed.data.session.access_token,
  refresh_token:signed.data.session.refresh_token});
 if(set.error)throw set.error;
 cookieHeader=[...cookies.entries()].map(([name,value])=>`${name}=${value}`).join("; ");
 check(cookieHeader.includes("auth-token"),"authenticated cookie session created");
 const warehouses=await admin.from("warehouses").insert([
  {id:wa,name:"Controls HTTP source "+suffix,code:"HCA"+suffix.slice(0,6),zone_type:"Ambient",status:"Active"},
  {id:wb,name:"Controls HTTP destination "+suffix,code:"HCB"+suffix.slice(0,6),zone_type:"Ambient",status:"Active"},
 ]);
 if(warehouses.error)throw warehouses.error;
 const today=new Date().toISOString().slice(0,10);
 const expiry=new Date(Date.now()+15*86400000).toISOString().slice(0,10);
 const added=await admin.from("stock_batches").insert({
  id:batch,batch_number:batch,product_id:product,warehouse_id:wa,bin_code:"A01",
  received_date:today,expiry_date:expiry,available_qty:300,reserved_qty:0,unit_cost_kes:120,
  quality_status:"Approved",fefo_rank:1,
 });
 if(added.error)throw added.error;
 const initial=await api("GET",`/api/bos/inventory-controls?warehouseId=${encodeURIComponent(wa)}`);
 check(initial.status===200 && initial.result.batches?.some(b=>b.id===batch),"authorized inventory snapshot lists physical batch");
 check(initial.result.capabilities?.canAdjust===true && initial.result.capabilities?.canTransfer===true,
  "Administrator has both stock-control permissions");
 check(initial.result.reconciliation?.some(row=>row.batch_id===batch && !row.requires_attention),
  "initial reconciliation report has no discrepancy");
 const adj=payload("adjust",{quantity:40},"ctrl-http-adj-"+suffix);
 const addedQty=await api("POST","/api/bos/inventory-controls",adj);
 check(addedQty.status===200 && Number(addedQty.result.result?.physicalAfter)===340,
  "positive physical adjustment through Next.js");
 const replay=await api("POST","/api/bos/inventory-controls",adj);
 check(replay.status===200 && replay.result.result?.replayed===true,
  "idempotent control replay returns same result");
 const conflicting=await api("POST","/api/bos/inventory-controls",{...adj,quantity:41});
 check(conflicting.status===409,"reused key and different quantity rejected");
 const wasted=await api("POST","/api/bos/inventory-controls",
  payload("wastage",{quantity:20},"ctrl-http-waste-"+suffix));
 check(wasted.status===200 && Number(wasted.result.result?.physicalAfter)===320,
  "wastage decreases physical inventory");
 const transferred=await api("POST","/api/bos/inventory-controls",
  payload("transfer",{quantity:100,destinationWarehouseId:wb},"ctrl-http-transfer-"+suffix));
 check(transferred.status===200 && Number(transferred.result.result?.physicalAfter)===220,
  "warehouse transfer debits source physical stock");
 const destId=transferred.result.result?.destinationBatchId;
 const dest=await api("GET",`/api/bos/inventory-controls?warehouseId=${encodeURIComponent(wb)}`);
 check(dest.status===200 && dest.result.batches?.some(b=>b.id===destId && Number(b.available_qty)===100
  && b.source_stock_batch_id===batch),"destination lot preserves transfer source and received quantity");
 const counted=await api("POST","/api/bos/inventory-controls",
  payload("reconcile",{countedQty:200},"ctrl-http-count-"+suffix));
 check(counted.status===200 && Number(counted.result.result?.quantityDelta)===-20,
  "physical cycle count posts exact negative difference");
 const recount=await api("POST","/api/bos/inventory-controls",
  payload("reconcile",{countedQty:200},"ctrl-http-zero-"+suffix));
 check(recount.status===200 && Number(recount.result.result?.quantityDelta)===0
  && recount.result.result.outboundMovementId===null,"matching recount stored without zero movement");

 const orderPayload={customer_id:"CUS-201",channel:"Institutional Contract",status:"Confirmed",
  requested_delivery_date:new Date(Date.now()+7*86400000).toISOString().slice(0,10),
  lines:[{product_id:product,quantity:150,unit_price_kes:150}]};
 const order=await browser.rpc("create_customer_order",{p_payload:orderPayload});
 if(order.error)throw order.error;
 orderId=order.data.orderId;
 const lineId=order.data.lines?.[0]?.id;
 check(Boolean(orderId&&lineId),"persisted customer order created for protected stock");
 const res=await api("POST","/api/bos/stock-allocation",{
  action:"reserve",orderLineId:lineId,warehouseId:wa,quantity:150,allowPartial:false,
  idempotencyKey:"ctrl-http-reserve-"+suffix,
 });
 check(res.status===200 && Number(res.result.result?.reservedQuantity)===150,
  "stock is reserved through existing allocation API");
 const denied=await api("POST","/api/bos/inventory-controls",
  payload("wastage",{quantity:51},"ctrl-http-blocked-"+suffix));
 check(denied.status===409,"stock control cannot destroy reserved customer stock");
 const now=await api("GET",`/api/bos/inventory-controls?warehouseId=${encodeURIComponent(wa)}`);
 check(now.status===200 && now.result.batches?.some(b=>b.id===batch
  && Number(b.available_qty)===200 && Number(b.reserved_qty)===150),
  "source physical and reservation balances remain consistent");
 check(now.result.operations?.length===5,"five successful stock-control operations recorded");
 const other=await api("POST","/api/bos/inventory-controls",
  payload("adjust",{quantity:0.0001},"ctrl-http-invalid-"+suffix));
 check(other.status===400,"invalid decimal precision rejected by API");
 const cross=await api("POST","/api/bos/inventory-controls",adj,"https://untrusted.example");
 check(cross.status===403,"cross-origin stock mutation denied");
 const anon=await fetch(baseUrl+"/api/bos/inventory-controls");
 check(anon.status===401,"anonymous inventory snapshot denied");
 const movements=await admin.from("stock_movements").select("batch_id,quantity_delta,transfer_group_id")
  .eq("reference_type","Stock Control").eq("reference_id",transferred.result.result.operationId);
 check(!movements.error && movements.data?.length===2
  && movements.data.reduce((sum,row)=>sum+Number(row.quantity_delta),0)===0,
  "paired transfer ledger entries reconcile to zero");

 const viewerRole=await admin.from("roles").select("id").eq("name","Viewer").single();
 const logisticsRole=await admin.from("roles").select("id").eq("name","Logistics Officer").single();
 if(viewerRole.error || logisticsRole.error || !viewerRole.data || !logisticsRole.data) {
  throw new Error("Viewer and Logistics role fixtures required");
 }
 const setRole=async (id)=>{
  const updated=await admin.from("users").update({role_id:id}).eq("id",userId);
  if(updated.error)throw updated.error;
 };
 await setRole(viewerRole.data.id);
 const viewer=await api("GET",`/api/bos/inventory-controls?warehouseId=${encodeURIComponent(wa)}`);
 check(viewer.status===200 && viewer.result.capabilities?.canAdjust===false,
  "Viewer can inspect but cannot mutate physical stock");
 const deniedViewer=await api("POST","/api/bos/inventory-controls",
  payload("adjust",{quantity:1},"ctrl-http-viewer-"+suffix));
 check(deniedViewer.status===403,"Viewer cannot adjust inventory");
 await setRole(logisticsRole.data.id);
 const logistics=await api("GET",`/api/bos/inventory-controls?warehouseId=${encodeURIComponent(wa)}`);
 check(logistics.status===403,"Logistics role without inventory.view cannot inspect stock details");
 await setRole(roles.data.id);
 console.log(`FINAL: ${assertions} authenticated stock-control HTTP assertions passed.`);
} finally {
 if(orderId) {
  sql(`begin;
   delete from public.audit_logs where entity_type='Stock Picking' and entity_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.audit_logs where entity_type='Stock Reservation Release' and entity_id in (select id::text from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.audit_logs where entity_type='Stock Reservation' and entity_id in (select id::text from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.fulfillment_sources where order_id='${orderId}';
   delete from public.stock_picking_lines where picking_request_id in (select id from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.stock_movements where reference_type='Stock Picking' and reference_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
   delete from public.stock_reservation_release_lines where release_id in (select id from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
   delete from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
   delete from public.stock_reservations where order_id='${orderId}';
   delete from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
   delete from public.audit_logs where entity_type='Customer Order' and entity_id='${orderId}';
   delete from public.customer_order_lines where order_id='${orderId}';
   delete from public.orders where id='${orderId}';
   commit;`);
 }
 sql(`begin;
  delete from public.stock_movements where reference_type='Stock Control'
   and reference_id in (select id::text from public.stock_control_operations where source_warehouse_id='${wa}');
  delete from public.audit_logs where entity_type='Stock Control'
   and entity_id in (select id::text from public.stock_control_operations where source_warehouse_id='${wa}');
  delete from public.stock_control_operations where source_warehouse_id='${wa}';
  delete from public.stock_batches where source_stock_batch_id='${batch}';
  delete from public.stock_batches where id='${batch}';
  delete from public.warehouses where id in ('${wa}','${wb}');
  ${userId ? `delete from public.users where id='${userId}';` : ""}
  commit;`);
 if(userId) {
  const deleted=await admin.auth.admin.deleteUser(userId);
  if(deleted.error)throw deleted.error;
 }
 console.log("Local stock-control HTTP fixtures cleaned.");
}
