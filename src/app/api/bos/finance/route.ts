import {NextRequest,NextResponse} from "next/server";
import {authorizeServerOperation} from "@/lib/auth/authorize-server-operation";
import {
 financeActionSchema,financeMutationPermissions,financeRpcError,
} from "@/lib/features/finance/contract";
const headers={"Cache-Control":"private, no-store, max-age=0"};
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
export async function GET(request:NextRequest){
 if(request.nextUrl.searchParams.size>0)return json({ok:false,error:"Unsupported finance query."},400);
 const auth=await authorizeServerOperation("finance.view");
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 const {data,error}=await auth.supabase.rpc("get_finance_snapshot");
 if(error){
  if(error.code==="42501")return json({ok:false,error:"Finance view permission denied."},403);
  console.error("[finance.api] snapshot",{code:error.code});
  return json({ok:false,error:"Unable to retrieve financial records."},503);
 }
 if(!data||typeof data!=="object"||Array.isArray(data)){
  return json({ok:false,error:"Financial snapshot unavailable."},503);
 }
 return json({ok:true,...data});
}
export async function POST(request:NextRequest){
 const origin=request.headers.get("origin");
 if(origin){
  let host:string;
  try{host=new URL(origin).host;}catch{return json({ok:false,error:"Invalid Origin header."},403);}
  if(![request.headers.get("host"),request.headers.get("x-forwarded-host")].includes(host)){
   return json({ok:false,error:"Cross-origin finance changes are prohibited."},403);
  }
 }
 let payload:unknown;
 try{payload=await request.json();}catch{return json({ok:false,error:"A JSON body is required."},400);}
 const parsed=financeActionSchema.safeParse(payload);
 if(!parsed.success)return json({ok:false,error:parsed.error.issues[0]?.message??"Invalid finance action."},400);
 const perm=financeMutationPermissions[parsed.data.action];
 const auth=await authorizeServerOperation(perm);
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 if((parsed.data.action==="record_customer_receipt"||
   parsed.data.action==="record_supplier_disbursement")
  && (parsed.data.allocations?.length??0)>0){
  const hasAllocationPermission=auth.operator.profile.permissions.includes("finance.allocate_payment");
  if(!hasAllocationPermission)return json({ok:false,error:"Payment allocation permission is required."},403);
 }
 const {data,error}=await auth.supabase.rpc("finance_action",{p_payload:parsed.data});
 if(error){
  const failure=financeRpcError(error);
  if(failure.status===503)console.error("[finance.api] action",
   {code:error.code,action:parsed.data.action});
  return json({ok:false,error:failure.error,retryable:failure.retryable},failure.status);
 }
 return json({ok:true,result:data,committed:true});
}
