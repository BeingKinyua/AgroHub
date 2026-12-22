import {NextRequest,NextResponse} from "next/server";
import {authorizeServerOperation} from "@/lib/auth/authorize-server-operation";
import {fulfillmentError} from "@/lib/features/fulfillment/contract";
import {
 fulfillmentSourcingQuery,fulfillmentSourcingSchema,
} from "@/lib/features/fulfillment/sourcing-contract";
const headers={"Cache-Control":"private, no-store, max-age=0"};
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
export async function GET(request:NextRequest){
 const query=fulfillmentSourcingQuery.safeParse(
  Object.fromEntries(request.nextUrl.searchParams.entries()));
 if(!query.success)return json({ok:false,error:"An orderId is required."},400);
 const auth=await authorizeServerOperation("procurement.view");
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 const db=auth.supabase;
 const {data:lines,error:linesError}=await db.from("customer_order_lines")
  .select("id,product_id").eq("order_id",query.data.orderId).limit(100);
 if(linesError){console.error("[fulfillment.sourcing] order_lines",{code:linesError.code});
  return json({ok:false,error:"Unable to read order sourcing requirements."},503)}
 const products=[...new Set((lines??[]).map(l=>l.product_id))];
 const [suppliers,poResult]=await Promise.all([
  db.from("suppliers").select("id,name,status").eq("status","Active")
   .is("archived_at",null).order("name").limit(100),
  db.from("purchase_orders").select("id,po_number,status,supplier_name,expected_date,total_kes")
   .eq("customer_order_id",query.data.orderId)
   .eq("purpose","Direct Customer Fulfillment")
   .order("created_at",{ascending:false}).limit(100),
 ]);
 if(suppliers.error||poResult.error)return json({ok:false,error:"Unable to read supplier purchase orders."},503);
 const poIds=(poResult.data??[]).map(po=>po.id);
 const [offerings,poLines]=await Promise.all([
  products.length?db.from("supplier_offerings")
   .select("id,supplier_id,product_id,current_cost_kes,min_order_qty,availability")
   .in("product_id",products).eq("is_retired",false).limit(300)
   :Promise.resolve({data:[],error:null}),
  poIds.length?db.from("purchase_order_lines")
   .select("id,purchase_order_id,product_id,customer_order_line_id,product_name,ordered_quantity,quoted_unit_cost_kes")
   .in("purchase_order_id",poIds).limit(300)
   :Promise.resolve({data:[],error:null}),
 ]);
 if(offerings.error||poLines.error)return json({ok:false,error:"Unable to load supplier offerings and order lines."},503);
 const poLineIds=(poLines.data??[]).map(l=>l.id);
 const receipts=poLineIds.length?await db.from("goods_receipt_lines")
  .select("purchase_order_line_id,received_quantity")
  .in("purchase_order_line_id",poLineIds).limit(500):
  {data:[],error:null};
 if(receipts.error)return json({ok:false,error:"Unable to read supplier receipts."},503);
 return json({ok:true,
  suppliers:suppliers.data??[],offerings:offerings.data??[],
  purchaseOrders:poResult.data??[],purchaseOrderLines:poLines.data??[],
  receipts:receipts.data??[],
 });
}
export async function POST(request:NextRequest){
 const origin=request.headers.get("origin");
 if(origin){
  let host:string;
  try{host=new URL(origin).host;}catch{return json({ok:false,error:"Invalid Origin header."},403);}
  if(![request.headers.get("host"),request.headers.get("x-forwarded-host")].includes(host)){
   return json({ok:false,error:"Cross-origin supplier changes are prohibited."},403);
  }
 }
 let payload:unknown;
 try{payload=await request.json();}catch{return json({ok:false,error:"JSON body required."},400);}
 const parsed=fulfillmentSourcingSchema.safeParse(payload);
 if(!parsed.success)return json({ok:false,error:parsed.error.issues[0]?.message??"Invalid direct sourcing request."},400);
 const perm=parsed.data.action==="create_direct_pr"?"procurement.create":"inventory.receive";
 const auth=await authorizeServerOperation(perm);
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 const {data,error}=await auth.supabase.rpc("fulfillment_sourcing",{p_payload:parsed.data});
 if(error){
  const failure=fulfillmentError(error);
  if(failure.status===503)console.error("[fulfillment.sourcing] rpc",{code:error.code,action:parsed.data.action});
  return json({ok:false,error:failure.error,retryable:failure.retryable},failure.status);
 }
 return json({ok:true,result:data,committed:true});
}
