import {NextResponse} from "next/server";
import {authorizeServerOperation} from "@/lib/auth/authorize-server-operation";
import {ensureQuotePdf,getQuotePdfDownload,readQuote,QuoteOperationError} from "@/lib/features/quotes/server";

export const runtime="nodejs";
type Context={params:Promise<{quoteId:string}>};
const response=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const failure=(error:unknown)=>{
 if(error instanceof QuoteOperationError)return response({ok:false,error:error.message},error.status);
 console.error("[quotes.pdf] Unexpected PDF operation failure",error instanceof Error?error.name:"unknown");
 return response({ok:false,error:"Unable to prepare the quotation document."},503);
};

export async function GET(_request:Request,{params}:Context){
 const auth=await authorizeServerOperation("customers.view");
 if(auth.ok===false)return response({ok:false,error:auth.error},auth.status);
 try{
  const {quoteId}=await params;
  const quote=await readQuote(quoteId,auth.supabase);
  if(!quote.pdf_storage_path)return response({ok:false,error:"PDF has not been generated yet."},404);
  const url=await getQuotePdfDownload(String(quote.pdf_storage_path),auth.supabase);
  return response({ok:true,url,sha256:quote.pdf_sha256});
 }catch(error){return failure(error)}
}
export async function POST(_request:Request,{params}:Context){
 const auth=await authorizeServerOperation("customers.edit");
 if(auth.ok===false)return response({ok:false,error:auth.error},auth.status);
 try{
  const {quoteId}=await params;
  const document=await ensureQuotePdf(quoteId,auth.supabase);
  const url=await getQuotePdfDownload(document.path,auth.supabase);
  return response({ok:true,url,sha256:document.sha256});
 }catch(error){return failure(error)}
}
