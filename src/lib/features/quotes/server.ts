import "server-only";
import {createHash} from "node:crypto";
import {createSupabaseAdminClient} from "@/lib/supabase/admin";
import {createSupabaseServerClient} from "@/lib/supabase/server";
import {buildCustomerQuotePdf,type PdfQuote,type PdfQuoteLine,type PdfCustomer} from "./pdf";

export const quotePdfBucket="customer-quote-pdfs";
type AuthClient=Awaited<ReturnType<typeof createSupabaseServerClient>>;
export class QuoteOperationError extends Error {
 constructor(message:string,readonly status:number=400){super(message);this.name="QuoteOperationError";}
}
const validId=(id:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

export async function readQuote(quoteId:string,client:AuthClient){
 if(!validId(quoteId))throw new QuoteOperationError("Invalid quotation reference.");
 const {data,error}=await client.from("customer_quotes").select("*").eq("id",quoteId).single();
 if(error||!data)throw new QuoteOperationError("Quotation unavailable or access denied.",404);
 return data;
}

export async function ensureQuotePdf(quoteId:string,client:AuthClient){
 const quote=await readQuote(quoteId,client);
 if(!["Approved","Sent","Accepted"].includes(String(quote.status)))
  throw new QuoteOperationError("Approve this quotation before creating its PDF.",409);
 if(quote.pdf_storage_path&&quote.pdf_sha256)return {path:String(quote.pdf_storage_path),sha256:String(quote.pdf_sha256)};
 const [{data:customer,error:customerError},{data:lines,error:linesError}]=await Promise.all([
  client.from("customers").select("name,email,county,delivery_zone,phone").eq("id",quote.customer_id).single(),
  client.from("customer_quote_lines").select("*").eq("quote_id",quoteId).order("position"),
 ]);
 if(customerError||!customer||linesError||!lines?.length)throw new QuoteOperationError("Unable to load the quotation's immutable customer and line snapshots.",503);
 const pdf=await buildCustomerQuotePdf(quote as PdfQuote,customer as PdfCustomer,lines as PdfQuoteLine[]);
 if(pdf.byteLength>5*1024*1024)throw new QuoteOperationError("Generated PDF exceeds the private document size limit.");
 const sha256=createHash("sha256").update(pdf).digest("hex");
 const path=`${quoteId}/v${quote.version}/${sha256}.pdf`;
 const admin=createSupabaseAdminClient();
 const uploaded=await admin.storage.from(quotePdfBucket).upload(path,Buffer.from(pdf),{
  contentType:"application/pdf",upsert:false,cacheControl:"3600",
 });
 if(uploaded.error){
  // Identical artifact may already exist after a previous retried operation.
  const existing=await admin.storage.from(quotePdfBucket).download(path);
  if(existing.error||!existing.data)throw new QuoteOperationError("Unable to persist the quotation PDF.",503);
  const existingHash=createHash("sha256").update(Buffer.from(await existing.data.arrayBuffer())).digest("hex");
  if(existingHash!==sha256)throw new QuoteOperationError("An existing PDF conflicts with the generated document.",409);
 }
 const recorded=await client.rpc("record_customer_quote_pdf",{p_quote_id:quoteId,p_path:path,p_sha256:sha256});
 if(recorded.error){
  const fresh=await readQuote(quoteId,client);
  if(fresh.pdf_storage_path&&fresh.pdf_sha256)
   return {path:String(fresh.pdf_storage_path),sha256:String(fresh.pdf_sha256)};
  throw new QuoteOperationError("PDF stored, but its secure quotation record could not be finalized.",503);
 }
 return {path,sha256};
}

export async function getQuotePdfDownload(path:string,client:AuthClient){
 const {data,error}=await client.storage.from(quotePdfBucket).createSignedUrl(path,120);
 if(error||!data?.signedUrl)throw new QuoteOperationError("Unable to authorize quotation PDF access.",403);
 return data.signedUrl;
}

export async function readStoredQuotePdf(path:string){
 const admin=createSupabaseAdminClient();
 const {data,error}=await admin.storage.from(quotePdfBucket).download(path);
 if(error||!data)throw new QuoteOperationError("Stored quotation PDF is unavailable.",503);
 return Buffer.from(await data.arrayBuffer());
}
