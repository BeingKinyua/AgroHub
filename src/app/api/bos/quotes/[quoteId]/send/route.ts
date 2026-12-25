import {NextResponse} from "next/server";
import {createHash} from "node:crypto";
import {authorizeServerOperation} from "@/lib/auth/authorize-server-operation";
import {createSupabaseAdminClient} from "@/lib/supabase/admin";
import {ensureQuotePdf,readStoredQuotePdf,readQuote,QuoteOperationError} from "@/lib/features/quotes/server";
import {sendCustomerQuotationEmail} from "@/lib/features/quotes/email";

export const runtime="nodejs";
type Context={params:Promise<{quoteId:string}>};
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const readableError=(err:unknown)=>err instanceof Error?err.message:"Unable to send quotation.";
export async function POST(_request:Request,{params}:Context){
 const auth=await authorizeServerOperation("customers.edit");
 if(auth.ok===false)return json({ok:false,error:auth.error},auth.status);
 const {quoteId}=await params;
 let claimed=false;
 try{
  if(!process.env.RESEND_API_KEY?.trim()||!process.env.RESEND_FROM_EMAIL?.trim())
   return json({ok:false,error:"Resend email delivery is not configured on this server."},503);
  const quote=await readQuote(quoteId,auth.supabase);
  if(quote.status!=="Approved")return json({ok:false,error:"Quotation must be approved and not already sent."},409);
  const {path,sha256}=await ensureQuotePdf(quoteId,auth.supabase);
  const {data:recipient,error:recipientError}=await auth.supabase.from("customers")
   .select("name,email").eq("id",quote.customer_id).single();
  if(recipientError||!recipient)return json({ok:false,error:"Unable to verify quote customer."},503);

  const claim=await auth.supabase.rpc("claim_customer_quote_delivery",{p_quote_id:quoteId});
  if(claim.error||!claim.data)return json({ok:false,error:claim.error?.message??"Delivery claim failed."},409);
  claimed=true;
  const email=String(claim.data);
  const file=await readStoredQuotePdf(path);
  if(createHash("sha256").update(file).digest("hex")!==sha256)
   throw new QuoteOperationError("Saved quote PDF failed integrity validation.",409);

  let sent:Awaited<ReturnType<typeof sendCustomerQuotationEmail>>;
  try{
   sent=await sendCustomerQuotationEmail({id:quote.id,version:quote.version,
    customerName:String(recipient.name),reference:quote.quote_number,
    validUntil:quote.valid_until,totalKes:Number(quote.subtotal_kes),email,file});
  }catch(error){
   // A transport timeout is ambiguous: leave the claim in Sending for safe retry
   // using the same Resend idempotency key rather than falsely reporting Failed.
   console.error("[quotes.send] transport outcome unknown",error instanceof Error?error.name:"unknown");
   return json({ok:false,error:"Email provider outcome is uncertain. Check Resend delivery logs before retrying."},503);
  }
  if(sent.error||!sent.data?.id){
   const admin=createSupabaseAdminClient();
   await admin.rpc("fail_customer_quote_delivery",{p_quote_id:quoteId,p_reason:"Resend rejected delivery"});
   console.error("[quotes.send] Resend explicitly rejected quotation delivery",sent.error?.name??"unknown");
   return json({ok:false,error:"Resend rejected the quotation email. Verify the sender domain, recipient and API configuration."},502);
  }
  const admin=createSupabaseAdminClient();
  const finalized=await admin.rpc("finish_customer_quote_delivery",{p_quote_id:quoteId,p_provider_id:sent.data.id});
  if(finalized.error){
   console.error("[quotes.send] provider accepted but DB finalization failed",finalized.error.code??"unknown");
   return json({ok:false,error:"Email provider accepted the quote, but its delivery record needs reconciliation. Do not send it again yet."},503);
  }
  return json({ok:true,email,providerMessageId:sent.data.id});
 }catch(error){
  if(claimed)console.error("[quotes.send] delivery claim retained for reconciliation",error instanceof Error?error.name:"unknown");
  const status=error instanceof QuoteOperationError?error.status:503;
  return json({ok:false,error:status===503?"Quotation delivery failed. Review server logs before retrying.":readableError(error)},status);
 }
}
