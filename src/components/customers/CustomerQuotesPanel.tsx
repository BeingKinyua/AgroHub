"use client";
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import {useSearchParams} from "next/navigation";
import {CalendarDays,FileText,Pencil,Plus,Search,Trash2,X} from "lucide-react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {useBos} from "@/lib/services/bos-context";
import {Card,EmptyState,StatusBadge} from "@/components/ui/primitives";
import {type CustomerRecord,kes,dateText} from "./customer-model";
import {QuoteDocumentCard} from "./QuoteDocumentCard";

const db=createSupabaseBrowserClient();
type Product={id:string;name:string;sku:string;unit:string;last_supplier_cost_kes:number;retail_price_kes:number;wholesale_price_kes:number;institutional_price_kes:number};
type Quote={id:string;quote_number:string;customer_id:string;version:number;description:string;start_date:string;valid_until:string;delivery_terms:string;payment_terms:string;sender_name:string;sender_contact:string;recipient_name:string;recipient_contact:string;status:string;subtotal_kes:number;estimated_cost_kes:number;margin_pct:number;requires_approval:boolean;pdf_storage_path:string|null;pdf_sha256:string|null;email_sent_at:string|null;email_to:string|null;delivery_state:string;email_attempts:number;created_by:string;approved_by:string|null;approved_at:string|null;created_at:string;updated_at:string};
type QuoteLine={id:string;quote_id:string;position:number;product_id:string;product_name:string;sku:string;unit:string;quantity:number;unit_price_kes:number;cost_basis_kes:number;line_total_kes:number};
type QuoteEvent={id:number;quote_id:string;event_type:string;actor_id:string;occurred_at:string;detail:string};
type Row={productId:string;quantity:string;price:string};
const today=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Nairobi"});
const freshRow=():Row=>({productId:"",quantity:"1",price:""});
const field="ui-field w-full";
const inputLabel="ui-meta mb-1 block font-medium";
const pill="ui-button ui-button-secondary ui-button-compact";
export function CustomerQuotesPanel({prefillCustomerId,createRequestToken,onPrefillHandled}:{prefillCustomerId?:string;createRequestToken?:number;onPrefillHandled?:()=>void}={}){
 const {can}=useBos();
 const query=useSearchParams();
 const openedFromLink=useRef(false);
 const canView=can("customers.view"),canEdit=can("customers.edit");
 const [quotes,setQuotes]=useState<Quote[]>([]),[lines,setLines]=useState<QuoteLine[]>([]),[events,setEvents]=useState<QuoteEvent[]>([]);
 const [customers,setCustomers]=useState<CustomerRecord[]>([]),[products,setProducts]=useState<Product[]>([]);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[docBusy,setDocBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [selected,setSelected]=useState<string|null>(null),[drawerTab,setDrawerTab]=useState("Summary"),[createOpen,setCreateOpen]=useState(false);
 const [search,setSearch]=useState(""),[statusFilter,setStatusFilter]=useState("All");
 const [customerId,setCustomerId]=useState(""),[description,setDescription]=useState(""),[startDate,setStartDate]=useState(today()),[validUntil,setValidUntil]=useState("");
 const [delivery,setDelivery]=useState("Delivery to customer location, subject to availability."),[payment,setPayment]=useState("");
 const [sender,setSender]=useState("Agro-Deliveries Kenya"),[senderContact,setSenderContact]=useState("");
 const [recipientContact,setRecipientContact]=useState(""),[rows,setRows]=useState<Row[]>([freshRow()]);
 const [partyEdit,setPartyEdit]=useState<"from"|"to"|null>(null);
 const [approverNames,setApproverNames]=useState<Record<string,string>>({});
 const processedCreateRequest=useRef<number>(0);
 const load=useCallback(async()=>{
  if(!canView){setLoading(false);return;}
  setLoading(true);
  const [q,l,c,p,h]=await Promise.all([
   db.from("customer_quotes").select("*").order("updated_at",{ascending:false}).limit(300),
   db.from("customer_quote_lines").select("*").order("position").limit(3000),
   db.from("customers").select("*").order("name"),
   db.from("products").select("id,name,sku,unit,last_supplier_cost_kes,retail_price_kes,wholesale_price_kes,institutional_price_kes").eq("status","Active").order("name"),
   db.from("customer_quote_events").select("*").order("occurred_at",{ascending:false}).limit(1500)
  ]);
  if(q.error||l.error||c.error||p.error||h.error)setError(q.error?.message??l.error?.message??c.error?.message??p.error?.message??h.error?.message??"Unable to load quotes");
  else {setQuotes((q.data??[]) as Quote[]);setLines((l.data??[]) as QuoteLine[]);setEvents((h.data??[]) as QuoteEvent[]);setCustomers((c.data??[]) as CustomerRecord[]);setProducts((p.data??[]) as Product[]);setError("");}
  const names=await db.rpc("get_customer_quote_approvers");
  if(names.data&&!names.error)setApproverNames(Object.fromEntries((names.data as {quote_id:string;approver_name:string}[]).map(row=>[row.quote_id,row.approver_name])));
  setLoading(false);
 },[canView]);
 useEffect(()=>{void load();},[load]);
 useEffect(()=>{const id=query.get("quoteId");if(!id||openedFromLink.current||!quotes.some(q=>q.id===id))return;openedFromLink.current=true;setSelected(id);setDrawerTab("Approvals");},[query,quotes]);
 useEffect(()=>{if(!createRequestToken||!prefillCustomerId||processedCreateRequest.current===createRequestToken)return;processedCreateRequest.current=createRequestToken;reset();setCustomerId(prefillCustomerId);const chosen=customers.find(c=>c.id===prefillCustomerId);setPayment(chosen?.payment_terms??"");setRecipientContact(chosen?[chosen.delivery_zone,chosen.county,chosen.phone,chosen.email].filter(Boolean).join(" · "):"");setCreateOpen(true);onPrefillHandled?.();},[createRequestToken,prefillCustomerId,customers,onPrefillHandled]);
 useEffect(()=>{if(!selected&&!createOpen)return;const handler=(event:KeyboardEvent)=>{if(event.key==="Escape"){setSelected(null);setCreateOpen(false);}};window.addEventListener("keydown",handler);return()=>window.removeEventListener("keydown",handler)},[selected,createOpen]);
 const activeQuote=quotes.find(q=>q.id===selected);
 const selectedCustomer=customers.find(c=>c.id===customerId);
 const selectedLines=lines.filter(l=>l.quote_id===selected).sort((a,b)=>a.position-b.position);
 const priced=useMemo(()=>rows.map(row=>{
  const product=products.find(p=>p.id===row.productId);
  const qty=Number(row.quantity),price=Number(row.price);
  return {...row,product,qty,price,cost:Number(product?.last_supplier_cost_kes??0),total:qty*price};
 }),[rows,products]);
 const subtotal=priced.reduce((sum,row)=>sum+(Number.isFinite(row.total)?row.total:0),0);
 const totalCost=priced.reduce((sum,row)=>sum+(Number.isFinite(row.qty)?row.qty*row.cost:0),0);
 const margin=subtotal>0?100*(subtotal-totalCost)/subtotal:0;
 const missingCost=priced.some(r=>r.product&&r.cost<=0);
 const requiresApproval=margin<15||missingCost;
 const filtered=quotes.filter(q=>{
  const customer=customers.find(c=>c.id===q.customer_id);
  return (statusFilter==="All"||q.status===statusFilter)&&[q.quote_number,q.description,customer?.name??""].join(" ").toLowerCase().includes(search.toLowerCase());
 });
 const updateRow=(idx:number,patch:Partial<Row>)=>setRows(old=>old.map((row,i)=>i===idx?{...row,...patch}:row));
 const selectProduct=(idx:number,id:string)=>{const p=products.find(p=>p.id===id);const cost=Number(p?.last_supplier_cost_kes??0);const suggested=cost>0?Math.ceil(cost/0.8*100)/100:Number(p?.institutional_price_kes||p?.wholesale_price_kes||p?.retail_price_kes||0);updateRow(idx,{productId:id,price:p&&suggested>0?String(suggested):""});};
 const reset=()=>{setCustomerId("");setDescription("");setStartDate(today());setValidUntil("");setDelivery("Delivery to customer location, subject to availability.");setPayment("");setSender("Agro-Deliveries Kenya");setSenderContact("");setRecipientContact("");setRows([freshRow()]);setPartyEdit(null);};
 async function saveQuote(e:FormEvent){
  e.preventDefault();if(!canEdit||busy)return;
  if(!customerId||!validUntil||validUntil<startDate||priced.some(r=>!r.product||!Number.isFinite(r.qty)||r.qty<=0||!Number.isFinite(r.price)||r.price<=0)||new Set(rows.map(r=>r.productId)).size!==rows.length){setError("Select an active customer, valid dates, and distinct catalog products with positive quantity and price.");return;}
  setBusy(true);setError("");
  const payload={customer_id:customerId,description,start_date:startDate,valid_until:validUntil,delivery_terms:delivery,payment_terms:payment,
   sender_name:sender,sender_contact:senderContact,recipient_contact:recipientContact,
   lines:priced.map(r=>({product_id:r.productId,quantity:r.qty,price:r.price}))};
  const created=await db.rpc("create_customer_quote",{p_payload:payload});
  if(created.error){setError(created.error.message);setBusy(false);return;}
  setNotice("Quotation saved as draft. Approval is required before pricing is applied.");
  window.dispatchEvent(new Event("agrohub:quotes-updated"));
  setBusy(false);setCreateOpen(false);reset();await load();setSelected(String(created.data));
 }
 async function transition(q:Quote,next:string){
  setBusy(true);setError("");const {error:err}=await db.rpc("transition_customer_quote",{p_quote_id:q.id,p_status:next});
  setBusy(false);if(err){setError(err.message);return;}
  setNotice("Quotation updated to "+next+".");window.dispatchEvent(new Event("agrohub:quotes-updated"));await load();
 }
 const quoteCustomer=customers.find(c=>c.id===activeQuote?.customer_id);

 async function viewPdf(q:Quote){
  if(docBusy)return;
  // Open synchronously to avoid browser pop-up blockers while the secure PDF is generated.
  const popup=window.open("about:blank","_blank");
  if(popup)popup.opener=null;
  setDocBusy(true);setError("");
  try{
   const response=await fetch("/api/bos/quotes/"+q.id+"/pdf",{method:q.pdf_storage_path?"GET":"POST",credentials:"same-origin"});
   const result=await response.json() as {ok:boolean;url?:string;error?:string};
   if(!response.ok||!result.ok||!result.url)throw new Error(result.error??"Unable to prepare PDF.");
   if(popup)popup.location.href=result.url;
   else window.location.assign(result.url);
   setNotice("Persistent quotation PDF available in the private document store.");
   await load();
  }catch(cause){popup?.close();setError(cause instanceof Error?cause.message:"Unable to open PDF.");}
  finally{setDocBusy(false);}
 }
 async function downloadPdf(q:Quote){
  setDocBusy(true);setError("");
  try{
   let response=await fetch("/api/bos/quotes/"+q.id+"/pdf",{credentials:"same-origin"});
   if(response.status===404&&canEdit)response=await fetch("/api/bos/quotes/"+q.id+"/pdf",{method:"POST",credentials:"same-origin"});
   const data=await response.json() as {url?:string;error?:string};
   if(!response.ok||!data.url)throw new Error(data.error??"Unable to download quotation.");
   const file=await fetch(data.url);
   if(!file.ok)throw new Error("Unable to download stored PDF.");
   const blob=await file.blob(),downloadUrl=URL.createObjectURL(blob);
   const anchor=document.createElement("a");anchor.href=downloadUrl;anchor.download=q.quote_number+".pdf";
   document.body.appendChild(anchor);anchor.click();anchor.remove();
   window.setTimeout(()=>URL.revokeObjectURL(downloadUrl),1000);
  }catch(cause){setError(cause instanceof Error?cause.message:"Download failed.");}
  finally{setDocBusy(false);}
 }
 async function deliver(q:Quote){
  if(docBusy||busy)return;
  const recipient=customers.find(c=>c.id===q.customer_id);
  if(!recipient?.email){setError("Set the institutional customer's email before sending.");return;}
  if(!window.confirm("Send "+q.quote_number+" as a PDF attachment to "+recipient.email+" via Resend?"))return;
  setDocBusy(true);setError("");
  try{
   const response=await fetch("/api/bos/quotes/"+q.id+"/send",{method:"POST",credentials:"same-origin"});
   const result=await response.json() as {ok:boolean;email?:string;error?:string};
   if(!response.ok||!result.ok)throw new Error(result.error??"Quotation email delivery failed.");
   setNotice("Resend accepted the quotation email for "+result.email+". The customer can now respond.");
   await load();
  }catch(cause){setError(cause instanceof Error?cause.message:"Unable to send quotation.");}
  finally{setDocBusy(false);}
 }
 if(!canView)return <p className="ui-meta">You do not have permission to view quotations.</p>;
 return <div className="space-y-4">
  {notice&&<p role="status" className="ui-meta">{notice}</p>}
  {error&&<p role="alert" className="text-sm text-[var(--status-danger-fg)]">{error}</p>}
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="ui-section-title">Quotes &amp; Tenders</h2><p className="ui-meta">Customer-specific offers. Approved customer agreements remain separate.</p></div>
   {canEdit&&<button className="ui-button ui-button-primary" type="button" onClick={()=>{reset();if(prefillCustomerId)setCustomerId(prefillCustomerId);setError("");setCreateOpen(true)}}><Plus size={16}/> New Quote</button>}</div>
  <div className="flex flex-wrap gap-2"><label className="relative min-w-[220px] flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 opacity-50" size={16}/><input aria-label="Search quotations" className={field+" pl-9"} placeholder="Search reference, description or customer" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   <select aria-label="Filter quotation status" className="ui-field" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>{["All","Draft","Pending Approval","Approved","Sent","Expired"].map(s=><option key={s}>{s}</option>)}</select></div>
  <Card padding="p-0">{loading?<p className="p-5 ui-meta">Loading quotations…</p>:filtered.length===0?<div className="p-5"><EmptyState title="No quotations" description="Create a customer-specific quotation to get started."/></div>:
   <div className="overflow-x-auto"><table className="ui-table w-full"><thead><tr>{["Reference","Type","Description","Version","Value","Valid Until / Deadline","Status","Owner","Updated"].map(h=><th key={h} className="whitespace-nowrap px-4 py-3 text-left">{h}</th>)}</tr></thead><tbody>{filtered.map(q=><tr key={q.id} className="cursor-pointer hover:bg-[var(--bg-hover)]" tabIndex={0} role="button" onClick={()=>{setSelected(q.id);setDrawerTab("Summary")}} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSelected(q.id);setDrawerTab("Summary")}}}><td className="px-4 py-3 font-medium whitespace-nowrap">{q.quote_number}</td><td className="px-4 py-3">Quote</td><td className="px-4 py-3 min-w-48">{q.description||customers.find(c=>c.id===q.customer_id)?.name}</td><td className="px-4 py-3">v{q.version}</td><td className="px-4 py-3 whitespace-nowrap">{kes(q.subtotal_kes)}</td><td className="px-4 py-3 whitespace-nowrap">{dateText(q.valid_until)}</td><td className="px-4 py-3"><StatusBadge status={q.status}/></td><td className="px-4 py-3 font-mono text-xs">{q.created_by.slice(0,8)}</td><td className="px-4 py-3 whitespace-nowrap">{dateText(q.updated_at)}</td></tr>)}</tbody></table></div>}</Card>
  {activeQuote&&<div className="fixed inset-0 z-[70] flex justify-end" role="presentation"><div className="absolute inset-0 bg-black/40" onClick={()=>setSelected(null)} aria-hidden="true"/>
   <aside role="dialog" aria-modal="true" aria-label={"Quote "+activeQuote.quote_number} className="relative flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xl">
    <div className="flex justify-between gap-4 border-b border-[var(--border-subtle)] p-5"><div><p className="ui-meta">Quotation · v{activeQuote.version}</p><h2 className="ui-section-title">{activeQuote.quote_number}</h2><StatusBadge status={activeQuote.status}/></div><button className={pill} type="button" onClick={()=>setSelected(null)} aria-label="Close quote"><X size={17}/></button></div>
    <div className="flex gap-2 overflow-x-auto border-b border-[var(--border-subtle)] p-3">{["Summary","Items & Pricing","Documents","Approvals","History"].map(t=><button type="button" key={t} className="ui-tab whitespace-nowrap" aria-pressed={drawerTab===t} onClick={()=>setDrawerTab(t)}>{t}</button>)}</div>
    <div className="flex-1 overflow-y-auto space-y-4 p-5">
     {drawerTab==="Summary"&&<div className="space-y-3"><p className="font-semibold">{quoteCustomer?.name??activeQuote.recipient_name}</p><p>{activeQuote.description||"Customer-specific product quotation"}</p><div className="grid gap-3 sm:grid-cols-2"><p><span className="ui-meta">Issued</span><br/>{dateText(activeQuote.start_date)}</p><p><span className="ui-meta">Valid until</span><br/>{dateText(activeQuote.valid_until)}</p><p><span className="ui-meta">Total</span><br/><strong>{kes(activeQuote.subtotal_kes)}</strong></p><p><span className="ui-meta">Status</span><br/>{activeQuote.status}</p></div><p className="ui-meta">Delivery terms</p><p className="whitespace-pre-wrap">{activeQuote.delivery_terms||"Not specified"}</p><p className="ui-meta">Payment terms</p><p className="whitespace-pre-wrap">{activeQuote.payment_terms||"Not specified"}</p></div>}
     {drawerTab==="Items & Pricing"&&<><div className="overflow-x-auto"><table className="ui-table w-full"><thead><tr>{["Product","Qty","Unit","Price","Total"].map(h=><th key={h} className="px-3 py-2 text-left">{h}</th>)}</tr></thead><tbody>{selectedLines.map(l=><tr key={l.id}><td className="px-3 py-2">{l.product_name}</td><td className="px-3 py-2">{l.quantity}</td><td className="px-3 py-2">{l.unit}</td><td className="px-3 py-2">{kes(l.unit_price_kes)}</td><td className="px-3 py-2">{kes(l.line_total_kes)}</td></tr>)}</tbody></table></div><p className="text-right font-semibold">Total: {kes(activeQuote.subtotal_kes)}</p>{canEdit&&<p className="ui-meta">Internal pricing only: estimated cost {kes(activeQuote.estimated_cost_kes)} · gross margin {activeQuote.margin_pct?.toFixed(1)}%</p>}</>}
     {drawerTab==="Documents"&&<div className="space-y-3">
      <p className="ui-meta">Quotation attachment · private PDF with versioned document history.</p>
      <QuoteDocumentCard quoteId={activeQuote.id} quoteNumber={activeQuote.quote_number}
       version={activeQuote.version} ready={Boolean(activeQuote.pdf_storage_path)}
       busy={docBusy} canSend={activeQuote.status==="Approved"&&canEdit}
       onOpen={()=>void viewPdf(activeQuote)} onDownload={()=>void downloadPdf(activeQuote)}
       onSend={()=>void deliver(activeQuote)}/>
      {activeQuote.email_sent_at&&<p className="ui-meta">Sent to {activeQuote.email_to} · {dateText(activeQuote.email_sent_at)}</p>}
      {activeQuote.status==="Draft"&&<p className="ui-meta">Approval is required before the controlled PDF can be produced.</p>}
     </div>}
     {drawerTab==="Approvals"&&<div className="space-y-3"><p>Gross margin: <strong>{activeQuote.margin_pct?.toFixed(1)}%</strong></p><p className="ui-meta">{activeQuote.requires_approval?"Below 15% margin: independent approval required.":"At least 15% margin: standard approval path."}</p>{activeQuote.status==="Draft"&&canEdit&&<button className={pill} disabled={busy} onClick={()=>void transition(activeQuote,activeQuote.requires_approval?"Pending Approval":"Approved")}>{activeQuote.requires_approval?"Request approval":"Approve Quote"}</button>}{activeQuote.status==="Pending Approval"&&canEdit&&<button className={pill} disabled={busy} onClick={()=>void transition(activeQuote,"Approved")}>Approve pricing</button>}{activeQuote.approved_at&&<p className="ui-meta">Approved {dateText(activeQuote.approved_at)} by {approverNames[activeQuote.id]??"Authorized reviewer"}</p>}</div>}
     {drawerTab==="History"&&<div className="space-y-3">{events.filter(event=>event.quote_id===activeQuote.id).map(event=><div key={event.id} className="border-b border-[var(--border-subtle)] pb-3"><strong>{event.event_type}</strong><p className="ui-meta">{new Date(event.occurred_at).toLocaleString("en-KE")} · {event.event_type==="Approved"?approverNames[activeQuote.id]??"Authorized reviewer":"Team member"}</p><p>{event.detail}</p></div>)}<p className="ui-meta">Version: {activeQuote.version}. Amendments require a new version rather than changing an approved offer.</p></div>}
    </div>
   </aside></div>}
  {createOpen&&<div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-3" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setCreateOpen(false)}}>
   <section role="dialog" aria-modal="true" aria-label="Create quotation" className="ui-surface flex max-h-[95vh] w-full max-w-4xl flex-col overflow-hidden shadow-[var(--shadow-lg)]">
    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4"><div><p className="ui-meta">Sales · Customer quotation</p><h2 className="ui-section-title">Create Quote</h2></div><button className={pill} onClick={()=>setCreateOpen(false)} aria-label="Close quote form"><X size={17}/></button></div>
    <form id="new-quote-form" className="flex-1 overflow-y-auto space-y-6 p-6" onSubmit={e=>void saveQuote(e)}>
     <section className="grid gap-5 md:grid-cols-2">
      <div className="space-y-2"><div className="flex items-center justify-between"><strong>From:</strong><button className={pill} type="button" aria-label="Edit sender" onClick={()=>setPartyEdit(partyEdit==="from"?null:"from")}><Pencil size={14}/></button></div><p className="font-medium">{sender}</p><p className="ui-meta">{senderContact||"Sender contact not set"}</p>{partyEdit==="from"&&<div className="space-y-2"><input className={field} aria-label="Sender organization" value={sender} onChange={e=>setSender(e.target.value)} required/><input className={field} aria-label="Sender address and contact" placeholder="Region, address, phone" value={senderContact} onChange={e=>setSenderContact(e.target.value)}/></div>}</div>
      <div className="space-y-2"><div className="flex items-center justify-between"><strong>To:</strong><button type="button" className={pill} aria-label="Edit recipient" onClick={()=>setPartyEdit(partyEdit==="to"?null:"to")}><Pencil size={14}/></button></div><select className={field} aria-label="Customer" required value={customerId} onChange={e=>{const c=customers.find(c=>c.id===e.target.value);setCustomerId(e.target.value);setPayment(c?.payment_terms??"");setRecipientContact(c?[c.delivery_zone,c.county,c.phone,c.email].filter(Boolean).join(" · "):"")}}><option value="">Select customer</option>{customers.filter(c=>c.status==="Active"&&c.is_institutional).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><p className="ui-meta">{selectedCustomer?.delivery_zone} {selectedCustomer?.county} · {selectedCustomer?.phone}</p>{partyEdit==="to"&&<input className={field} aria-label="Recipient address and contact" placeholder="Region, address, phone" value={recipientContact} onChange={e=>setRecipientContact(e.target.value)}/>}</div>
     </section>
     <section className="grid gap-3 border-t border-[var(--border-subtle)] pt-5 sm:grid-cols-3">
      <label><span className={inputLabel}>Quote Number</span><input className={field} disabled value="Assigned when saved" readOnly/></label>
      <label><span className={inputLabel}>Start Date</span><div className="relative"><CalendarDays className="absolute right-3 top-3 opacity-50" size={15}/><input className={field} type="date" required value={startDate} onChange={e=>setStartDate(e.target.value)}/></div></label>
      <label><span className={inputLabel}>Due Date / Valid Until</span><input className={field} type="date" min={startDate} required value={validUntil} onChange={e=>setValidUntil(e.target.value)}/></label>
     </section>
     <section className="space-y-4 border-t border-[var(--border-subtle)] pt-5"><h3 className="font-semibold">Details:</h3><label><span className={inputLabel}>Description</span><input className={field} maxLength={500} placeholder="Produce supply quotation for December" value={description} onChange={e=>setDescription(e.target.value)}/></label>
      {rows.map((row,i)=>{const p=priced[i];return <div key={i} className="rounded-xl border border-[var(--border-subtle)] p-4"><div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_0.7fr_0.8fr_1fr]">
       <label><span className={inputLabel}>Prod *</span><select required aria-label={"Product "+(i+1)} className={field+(!row.productId?" border-[var(--status-danger-fg)]":"")} value={row.productId} onChange={e=>selectProduct(i,e.target.value)}><option value="">Select product</option>{products.map(prod=><option key={prod.id} value={prod.id}>{prod.name} · {prod.sku}</option>)}</select>{!row.productId&&<small className="text-[var(--status-danger-fg)]">Title is required!</small>}</label>
       <label><span className={inputLabel}>Quantity</span><input className={field} type="number" min=".001" step=".001" required value={row.quantity} onChange={e=>updateRow(i,{quantity:e.target.value})}/></label>
       <label><span className={inputLabel}>Unit</span><input className={field} readOnly disabled value={p.product?.unit??"—"}/></label>
       <label><span className={inputLabel}>Price (KES)</span><input className={field} type="number" min=".01" step=".01" required value={row.price} onChange={e=>updateRow(i,{price:e.target.value})}/></label>
       </div><div className="mt-3 flex items-center justify-between gap-3"><p className="ui-meta">Line total: {kes(Number.isFinite(p.total)?p.total:0)} · Cost basis: {p.product&&p.cost>0?kes(p.cost):"Unavailable"} · Suggested margin: 20%</p><button className="ui-button ui-button-ghost ui-button-compact text-[var(--status-danger-fg)]" type="button" disabled={rows.length===1} onClick={()=>setRows(old=>old.filter((_,idx)=>idx!==i))}><Trash2 size={14}/> Remove</button></div>
      </div>})}
      <button type="button" className={pill} onClick={()=>setRows(old=>[...old,freshRow()])}><Plus size={15}/> Add item</button>
     </section>
     <section className="grid gap-4 border-t border-[var(--border-subtle)] pt-5 md:grid-cols-2"><label><span className={inputLabel}>Delivery terms</span><textarea className={field} rows={3} maxLength={1500} value={delivery} onChange={e=>setDelivery(e.target.value)}/></label><label><span className={inputLabel}>Payment terms</span><textarea className={field} rows={3} maxLength={1500} value={payment} onChange={e=>setPayment(e.target.value)}/></label></section>
     <section className="rounded-xl border border-[var(--border-subtle)] p-4"><div className="flex flex-wrap justify-between gap-2"><strong>Total: {kes(subtotal)}</strong><span>Estimated margin: <strong>{margin.toFixed(1)}%</strong></span></div><p className="ui-meta mt-2">{missingCost?"Missing cost basis: independent pricing approval required.":requiresApproval?"Below 15% margin: independent pricing approval required.":"Standard approval path."} Cost basis is refreshed and validated by the server on save. Margin excludes delivery overhead and taxes. Confirm product VAT treatment before issuing.</p></section>
    </form>
    <footer className="sticky bottom-0 flex flex-wrap justify-end gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] px-6 py-4"><button className={pill} type="button" disabled={busy} onClick={()=>setCreateOpen(false)}>Cancel</button><button className="ui-button ui-button-primary" type="submit" form="new-quote-form" disabled={busy}>{busy?"Saving…":"Save Quote"}</button></footer>
   </section></div>}
 </div>;
}
