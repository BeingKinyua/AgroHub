import {NextRequest,NextResponse} from "next/server";
import {authorizeServerOperation} from "@/lib/auth/authorize-server-operation";
import {financeStatementQuerySchema} from "@/lib/features/finance/contract";
const headers={"Cache-Control":"private, no-store, max-age=0"};
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
export async function GET(request:NextRequest){
 const query=financeStatementQuerySchema.safeParse(
  Object.fromEntries(request.nextUrl.searchParams.entries()));
 if(!query.success)return json({ok:false,error:query.error.issues[0]?.message??"Invalid customer statement query."},400);
 const auth=await authorizeServerOperation("finance.view");
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 const {data,error}=await auth.supabase.rpc("get_finance_customer_statement",{
  p_customer_id:query.data.customerId,
  p_from:query.data.from??null,p_to:query.data.to??null,
 });
 if(error){
  if(error.code==="42501")return json({ok:false,error:"Finance view permission denied."},403);
  if(error.code==="P0002")return json({ok:false,error:"Customer not found."},404);
  if(error.code==="22023")return json({ok:false,error:error.message},400);
  console.error("[finance.api] customer_statement",{code:error.code});
  return json({ok:false,error:"Unable to retrieve customer statement."},503);
 }
 if(!data||typeof data!=="object"||Array.isArray(data)){
  return json({ok:false,error:"Statement unavailable."},503);
 }
 return json({ok:true,...data});
}
