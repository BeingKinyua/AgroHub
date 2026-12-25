import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type PdfQuote = {
 quote_number:string;version:number;description:string;start_date:string;valid_until:string;
 sender_name:string;sender_contact:string;recipient_name:string;recipient_contact:string;
 delivery_terms:string;payment_terms:string;subtotal_kes:number;currency:string;
};
export type PdfQuoteLine = {
 product_name:string;sku:string;unit:string;quantity:number;unit_price_kes:number;line_total_kes:number;
};
export type PdfCustomer = {name:string;email:string;county?:string;delivery_zone?:string;phone?:string};

const ink=rgb(.10,.19,.16),green=rgb(.15,.43,.29),muted=rgb(.37,.45,.41),rule=rgb(.85,.89,.86);
const width=595.28,height=841.89,margin=46;
const safe=(value:unknown)=>String(value??"").normalize("NFKD")
 .replace(/[\u0300-\u036f]/g,"")
 .replace(/[\u2018\u2019]/g,"'").replace(/[\u201C\u201D]/g,'"')
 .replace(/[\u2013\u2014]/g,"-").replace(/[\u2022]/g,"-")
 .replace(/[^\x20-\x7E\n]/g,"").trim();
const money=(n:number)=>Number(n).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2});

export async function buildCustomerQuotePdf(quote:PdfQuote,customer:PdfCustomer,lines:PdfQuoteLine[]):Promise<Uint8Array>{
 if(!lines.length)throw new Error("Cannot generate an empty quotation");
 const pdf=await PDFDocument.create();
 // Use the immutable quote creation date for PDF metadata: no document-time surprises.
 pdf.setTitle(`Quotation ${quote.quote_number}`);
 pdf.setAuthor(safe(quote.sender_name));
 pdf.setSubject("Agro-Deliveries Kenya institutional quotation");
 const regular=await pdf.embedFont(StandardFonts.Helvetica);
 const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
 let page:PDFPage=pdf.addPage([width,height]),y=height-52;
 const print=(s:unknown,x:number,yy:number,size=10,font:PDFFont=regular,color=ink)=>
  page.drawText(safe(s),{x,y:yy,size,font,color});
 const wrap=(s:unknown,maxWidth:number,font:PDFFont=regular,size=10)=>{
  const words=safe(s).split(/\s+/).filter(Boolean);
  if(!words.length)return [""];
  const rows:string[]=[];let current="";
  for(const word of words){
   const proposal=current?current+" "+word:word;
   if(font.widthOfTextAtSize(proposal,size)<=maxWidth){current=proposal;continue;}
   if(current){rows.push(current);current="";}
   if(font.widthOfTextAtSize(word,size)<=maxWidth){current=word;continue;}
   let segment="";
   for(const letter of word){
    if(font.widthOfTextAtSize(segment+letter,size)>maxWidth&&segment){rows.push(segment);segment="";}
    segment+=letter;
   }
   current=segment;
  }
  if(current)rows.push(current);
  return rows;
 };
 const foot=()=>{
  page.drawLine({start:{x:margin,y:48},end:{x:width-margin,y:48},thickness:1,color:rule});
  print("Agro-Deliveries Kenya | Customer-specific commercial quotation",margin,33,8,regular,muted);
 };
 const newPage=()=>{foot();page=pdf.addPage([width,height]);y=height-55;print(quote.quote_number+"  /  Continued",margin,y,9,bold,muted);y-=29;};
 const block=(s:unknown,x:number,maxWidth:number,font=regular,size=10,lineHeight=14)=>{
  const rows=wrap(s,maxWidth,font,size);
  for(const r of rows){if(y<100)newPage();print(r,x,y,size,font);y-=lineHeight;}
 };
 page.drawRectangle({x:0,y:height-16,width,height:16,color:green});
 print(quote.sender_name,margin,y,19,bold,green);
 y-=27;
 block(quote.sender_contact||"Kenya",margin,260,regular,9,13);
 const right=width-232;
 print("QUOTATION",right,height-53,21,bold,green);
 print(quote.quote_number+" / Version "+quote.version,right,height-76,10,bold,ink);
 print("Issued: "+quote.start_date,right,height-95,9);
 print("Valid until: "+quote.valid_until,right,height-110,9);
 y=Math.min(y,height-156);
 page.drawLine({start:{x:margin,y},end:{x:width-margin,y},thickness:1.2,color:rule});y-=24;
 print("PREPARED FOR",margin,y,8,bold,muted);y-=18;
 block(customer.name,margin,width-2*margin,bold,13,17);
 const destination=[customer.delivery_zone,customer.county,customer.phone,customer.email].filter(Boolean).join(" | ");
 block(destination||quote.recipient_contact,margin,width-2*margin,regular,9,14);
 y-=15;
 if(quote.description){print("DESCRIPTION",margin,y,8,bold,muted);y-=17;block(quote.description,margin,width-2*margin,regular,10,14);y-=15;}
 const tableHeader=()=>{
  if(y<100)newPage();
  page.drawRectangle({x:margin,y:y-9,width:width-2*margin,height:28,color:rgb(.93,.96,.94)});
  print("PRODUCT",margin+8,y,9,bold);
  print("QTY",margin+285,y,9,bold);
  print("UNIT",margin+333,y,9,bold);
  print("RATE (KES)",margin+382,y,8,bold);
  print("TOTAL",margin+468,y,8,bold);
  y-=33;
 };
 tableHeader();
 for(const line of lines){
  const nameLines=wrap(line.product_name,255,regular,9);
  const skuLines=wrap(line.sku,255,regular,7);
  const rowHeight=Math.max(35,12*nameLines.length+18);
  if(y-rowHeight<127){newPage();tableHeader();}
  let labelY=y;
  for(const name of nameLines){print(name,margin+8,labelY,9);labelY-=12;}
  for(const sku of skuLines)print(sku,margin+8,labelY,7,regular,muted);
  print(line.quantity,margin+285,y,9);
  print(line.unit,margin+333,y,8);
  print(money(line.unit_price_kes),margin+382,y,9);
  print(money(line.line_total_kes),margin+468,y,9,bold);
  y-=rowHeight;
  page.drawLine({start:{x:margin,y:y+9},end:{x:width-margin,y:y+9},thickness:.7,color:rule});
 }
 if(y<160)newPage();
 y-=18;print("TOTAL (KES)",margin+337,y,11,bold);
 print(money(quote.subtotal_kes),margin+452,y,13,bold,green);
 y-=40;
 const terms=[
  ["DELIVERY TERMS",quote.delivery_terms||"As agreed with customer."],
  ["PAYMENT TERMS",quote.payment_terms||"As agreed with customer."],
 ];
 for(const [title,body] of terms){
  if(y<145)newPage();
  print(title,margin,y,9,bold,muted);y-=18;
  block(body,margin,width-2*margin,regular,9,13);y-=19;
 }
 if(y<100)newPage();
 block("All rates are in KES. Verify applicable taxes and written delivery terms before acceptance. This quotation is not a tax invoice, order or payment receipt.",margin,width-2*margin,regular,8,12);
 foot();
 const pages=pdf.getPages();
 pages.forEach((p,index)=>p.drawText(`Page ${index+1} of ${pages.length}`,{x:width-94,y:33,size:8,font:regular,color:muted}));
 return pdf.save({useObjectStreams:false});
}
