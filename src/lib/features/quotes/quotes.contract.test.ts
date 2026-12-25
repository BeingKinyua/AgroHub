import assert from "node:assert/strict";
import {PDFDocument} from "pdf-lib";
import {buildCustomerQuotePdf,type PdfQuoteLine} from "./pdf";

async function run(){
 const quote={
  quote_number:"QUO-2026-000001",version:1,
  description:"Local sample quotation - no external sending",
  start_date:"2026-12-24",valid_until:"2026-12-30",
  sender_name:"Agro-Deliveries Kenya",sender_contact:"Nairobi, Kenya",
  recipient_name:"Sample institution",recipient_contact:"Nairobi",
  delivery_terms:"Deliver in clean, inspected crates.",
  payment_terms:"Net 30 after verified delivery",subtotal_kes:50000,currency:"KES"
 };
 const customer={name:"Sample Nairobi Institution",email:"sample@example.org",county:"Nairobi",delivery_zone:"Karen",phone:"0700000000"};
 const lines:PdfQuoteLine[]=Array.from({length:36},(_,index)=>({
  product_name:"Fresh seasonal horticultural produce item "+(index+1),
  sku:"AD-VEG-"+String(index+1).padStart(3,"0"),
  unit:"kilograms",quantity:25,unit_price_kes:50,line_total_kes:1250,
 }));
 const bytes=await buildCustomerQuotePdf(quote,customer,lines);
 assert.equal(Buffer.from(bytes).subarray(0,5).toString("utf8"),"%PDF-");
 const parsed=await PDFDocument.load(bytes);
 assert.ok(parsed.getPageCount()>1,"Long customer quotes must paginate");
 assert.ok(bytes.byteLength<5*1024*1024,"PDF must fit private storage bucket");
 await assert.rejects(()=>buildCustomerQuotePdf(quote,customer,[]));
 console.log("Quotation PDF: valid bytes, multipage, private storage size limit and empty quote guard PASS");
}
void run().catch(error=>{console.error(error);process.exitCode=1;});
