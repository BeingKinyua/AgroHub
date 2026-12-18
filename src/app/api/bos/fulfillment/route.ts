import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentOperator } from "@/lib/auth/server-identity";
import { hasDatabasePermission } from "@/lib/auth/identity-access";
import type { PermissionKey } from "@/types/domain/bos";
import { fulfillmentActionSchema, fulfillmentError,
  fulfillmentPermissions, fulfillmentQuerySchema,
} from "@/lib/features/fulfillment/contract";

const noStore={"Cache-Control":"private, no-store, max-age=0"};
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:noStore});
async function authorizeAny(permissions:PermissionKey[]){
  const operator=await getCurrentOperator();
  if(operator.ok === false) return {ok:false as const,status:operator.status,error:operator.error};
  const owned=operator.profile.permissions;
  if(!Array.isArray(owned))return {ok:false as const,status:503,error:"Unable to verify employee permissions."};
  if(!permissions.some(p=>hasDatabasePermission(p,owned))){
    return {ok:false as const,status:403,error:"Required fulfillment permission is missing."};
  }
  return {ok:true as const,supabase:await createSupabaseServerClient()};
}
export async function GET(request:NextRequest){
 const query=fulfillmentQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams.entries()));
 if(!query.success)return json({ok:false,error:query.error.issues[0]?.message??"Invalid fulfillment query."},400);
 const authorization=await authorizeAny(["orders.view","fulfillment.view","deliveries.view"]);
 if(!authorization.ok)return json({ok:false,error:authorization.error},authorization.status);
 const {data,error}=await authorization.supabase.rpc("get_fulfillment_snapshot",{
   p_order_id:query.data.orderId??null,p_run_id:query.data.runId??null,
 });
 if(error){
  if(error.code==="42501")return json({ok:false,error:"Fulfillment access denied."},403);
  console.error("[fulfillment.api] snapshot_failed",{code:error.code});
  return json({ok:false,error:"Unable to retrieve persisted fulfillment records."},503);
 }
 if(!data || typeof data!=="object" || Array.isArray(data)){
  return json({ok:false,error:"Fulfillment snapshot unavailable."},503);
 }
 return json({ok:true,...data});
}
export async function POST(request:NextRequest){
 const origin=request.headers.get("origin");
 if(origin){
  let host:string;
  try {host=new URL(origin).host;}catch{return json({ok:false,error:"Invalid Origin header."},403);}
  if(![request.headers.get("host"),request.headers.get("x-forwarded-host")].includes(host)){
   return json({ok:false,error:"Cross-origin fulfillment changes are prohibited."},403);
  }
 }
 let payload:unknown;
 try{payload=await request.json();}catch{return json({ok:false,error:"A valid JSON body is required."},400);}
 const parsed=fulfillmentActionSchema.safeParse(payload);
 if(!parsed.success)return json({ok:false,error:parsed.error.issues[0]?.message??"Invalid fulfillment action."},400);
 const permission=fulfillmentPermissions[parsed.data.action] as PermissionKey;
 const authorization=await authorizeAny([permission]);
 if(!authorization.ok)return json({ok:false,error:authorization.error},authorization.status);
 const {data,error}=await authorization.supabase.rpc("fulfillment_action",{p_payload:parsed.data});
 if(error){
  const failure=fulfillmentError(error);
  if(failure.status===503)console.error("[fulfillment.api] mutation_failed",{code:error.code,action:parsed.data.action});
  return json({ok:false,error:failure.error,retryable:failure.retryable},failure.status);
 }
 return json({ok:true,result:data,committed:true});
}
