import "server-only";
import {Resend} from "resend";
import {createHash} from "node:crypto";

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]!));
export const quoteDeliveryKey=(quoteId:string,version:number,to:string)=>
 "agrohub-quote/"+quoteId+"/v"+version+"/"+createHash("sha256").update(to.toLowerCase().trim()).digest("hex").slice(0,20);

export function quotationEmailContent(input:{name:string;quoteNumber:string;validUntil:string;totalKes:number}){
 const name=escapeHtml(input.name),number=escapeHtml(input.quoteNumber),expiry=escapeHtml(input.validUntil);
 const total=Number(input.totalKes).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2});
 return {
  subject:`Agro-Deliveries Kenya quotation ${input.quoteNumber}`,
  html:`<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#20382c">
   <h2 style="color:#236c43">Agro-Deliveries Kenya</h2>
   <p>Dear ${name},</p>
   <p>Please find our quotation <strong>${number}</strong> attached as a PDF.</p>
   <p><strong>Quotation value:</strong> KES ${total}<br/><strong>Valid until:</strong> ${expiry}</p>
   <p>Kindly review the attached product prices and terms. If acceptable, please respond with your written acceptance or purchase order.</p>
   <p>Regards,<br/>Agro-Deliveries Kenya</p>
   <p style="font-size:12px;color:#627567">This is a commercial quotation, not an invoice or payment request.</p>
  </div>`,
  text:`Dear ${input.name},\n\nAttached is Agro-Deliveries Kenya quotation ${input.quoteNumber} for KES ${total}, valid until ${input.validUntil}. Please review the product prices and terms and reply with your written acceptance or purchase order.\n\nAgro-Deliveries Kenya`,
 };
}

export async function sendCustomerQuotationEmail(input:{
 id:string;version:number;customerName:string;reference:string;validUntil:string;
 totalKes:number;email:string;file:Buffer;
}){
 const apiKey=process.env.RESEND_API_KEY?.trim(),from=process.env.RESEND_FROM_EMAIL?.trim();
 if(!apiKey||!from||apiKey.includes("your_"))throw new Error("Resend is not configured for quotation delivery.");
 const resend=new Resend(apiKey);
 const body=quotationEmailContent({name:input.customerName,quoteNumber:input.reference,
  validUntil:input.validUntil,totalKes:input.totalKes});
 return resend.emails.send({
  from,to:input.email,subject:body.subject,html:body.html,text:body.text,
  attachments:[{filename:`${input.reference}.pdf`,content:input.file}],
 },{idempotencyKey:quoteDeliveryKey(input.id,input.version,input.email)});
}
