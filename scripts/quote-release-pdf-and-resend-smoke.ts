import {config} from "dotenv";
import {writeFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PDFDocument} from "pdf-lib";
import {Resend} from "resend";
import {buildCustomerQuotePdf} from "../src/lib/features/quotes/pdf";

config({path:".env.local",quiet:true});
async function main(){
 const quote={quote_number:"QUO-SMOKE-2026-001",version:1,
  description:"INTERNAL RELEASE TEST: produce pricing layout, not a commercial offer",
  start_date:"2026-12-25",valid_until:"2027-01-02",sender_name:"Agro-Deliveries Kenya",
  sender_contact:"Nairobi, Kenya | QA only",recipient_name:"Resend delivery simulator",
  recipient_contact:"delivered@resend.dev",delivery_terms:"INTERNAL TEST ONLY",
  payment_terms:"INTERNAL TEST ONLY",subtotal_kes:1250,currency:"KES"};
 const lines=Array.from({length:20},(_,i)=>({product_name:`Test Produce ${i+1}`,
  sku:`TEST-VEG-${String(i+1).padStart(3,"0")}`,unit:"kilograms",
  quantity:2,unit_price_kes:31.25,line_total_kes:62.5}));
 const customer={name:"Internal QA / Delivery Simulator",email:"delivered@resend.dev",
  county:"Nairobi",delivery_zone:"Test only"};
 const bytes=await buildCustomerQuotePdf(quote,customer,lines);
 const pdf=await PDFDocument.load(bytes);
 if(pdf.getPageCount()<1||Buffer.from(bytes).subarray(0,5).toString()!=="%PDF-")
  throw Error("Invalid generated PDF");
 const out=join(tmpdir(),"agrohub-quote-release-smoke.pdf");
 writeFileSync(out,bytes);
 console.log(JSON.stringify({pdfFile:out,bytes:bytes.length,pages:pdf.getPageCount(),sizeWithinLimit:bytes.length<5242880}));
 if(process.env.AGROHUB_SEND_SAFE_RESEND_SMOKE!=="1"){console.log("RESEND_SKIPPED: Set AGROHUB_SEND_SAFE_RESEND_SMOKE=1 to send to Resend test simulator.");return;}
 if(!process.env.RESEND_API_KEY||!process.env.RESEND_FROM_EMAIL)throw Error("Missing Resend configuration");
 const content={subject:"AgroHub quotation controlled release smoke [TEST ONLY]",
  text:"This is a noncommercial test of PDF email delivery. No customer data is included.",
  html:"<p>This is a <strong>controlled AgroHub quotation release test</strong>. No customer data is included.</p>"};
 const resend=new Resend(process.env.RESEND_API_KEY);
 const result=await resend.emails.send({from:process.env.RESEND_FROM_EMAIL,to:"delivered@resend.dev",
  ...content,attachments:[{filename:"agrohub-release-test.pdf",content:Buffer.from(bytes)}]},
  {idempotencyKey:"agrohub-quote-release-safe-test-20261225"});
 if(result.error||!result.data?.id)throw Error("Resend rejected controlled test: "+(result.error?.message??"No provider ID"));
 console.log(JSON.stringify({resendTest:"accepted_by_provider",recipient:"delivered@resend.dev",providerId:result.data.id}));
}
void main().catch(error=>{console.error("RELEASE_SMOKE_FAILED:",error instanceof Error?error.message:String(error));process.exitCode=1;});
