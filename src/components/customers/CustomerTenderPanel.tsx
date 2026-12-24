"use client";

import {useState,type FormEvent} from "react";
import {FileText,Plus,Download} from "lucide-react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {Modal,StatusBadge} from "@/components/ui/primitives";
import {type CustomerRecord,type CustomerAgreement,type CustomerAgreementLine,type CatalogProduct,kes,dateText} from "./customer-model";

const supabase=createSupabaseBrowserClient();
type PriceRow={productId:string;price:string};

export function CustomerTenderPanel({customer,agreements,lines,products,canEdit,onChange,open,setOpen}:{
 customer:CustomerRecord;agreements:CustomerAgreement[];lines:CustomerAgreementLine[];
 products:CatalogProduct[];canEdit:boolean;onChange:()=>void;
 open:boolean;setOpen:(n:boolean)=>void;
}){
 const active=agreements.filter(a=>a.status==="Active").sort((a,b)=>b.approved_at!.localeCompare(a.approved_at!));
 const [reference,setReference]=useState(customer.tender_reference??"");
 const [effectiveFrom,setEffectiveFrom]=useState(new Date().toISOString().slice(0,10));
 const [effectiveTo,setEffectiveTo]=useState("");
 const [notes,setNotes]=useState("");
 const [file,setFile]=useState<File|null>(null);
 const [editingDraft,setEditingDraft]=useState<CustomerAgreement|null>(null);
 const [priceRows,setPriceRows]=useState<PriceRow[]>([{productId:"",price:""}]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const updateRow=(i:number,patch:Partial<PriceRow>)=>setPriceRows(old=>old.map((row,index)=>index===i?{...row,...patch}:row));
 const resumeDraft=(agreement:CustomerAgreement)=>{
  setEditingDraft(agreement);setReference(agreement.tender_reference);setEffectiveFrom(agreement.effective_from);
  setEffectiveTo(agreement.effective_to);setNotes(agreement.notes);setFile(null);
  const existing=lines.filter(line=>line.agreement_id===agreement.id).map(line=>({productId:line.product_id,price:String(line.agreed_price_kes)}));
  setPriceRows(existing.length?existing:[{productId:"",price:""}]);setError("");setOpen(true);
 };
 const showDocument=async(path:string|null)=>{
  if(!path){setError("No verified PDF file is linked to this agreement.");return;}
  const {data,error:err}=await supabase.storage.from("customer-tenders").createSignedUrl(path,120);
  if(err||!data?.signedUrl){setError(err?.message??"Unable to open tender document.");return;}
  window.open(data.signedUrl,"_blank","noopener,noreferrer");
 };
 async function approve(agreement:CustomerAgreement){
  if(!canEdit||busy||!window.confirm("Approve this tender version and supersede the active version? Approved prices cannot be edited."))return;
  setBusy(true);setError("");const {error:err}=await supabase.rpc("approve_customer_agreement",{p_agreement_id:agreement.id});
  setBusy(false);if(err){setError(err.message);return;}
  setNotice("Tender approved. Its verified document is available in Documents.");onChange();
 }
 async function createAgreement(e:FormEvent){
  e.preventDefault();if(!canEdit||busy)return;
  if ((!editingDraft?.document_path && !file) || (file && (file.type!=="application/pdf"||file.size>10*1024*1024))){
    setError("Choose a PDF document no larger than 10 MB.");return;
  }
  const valid=priceRows.every(r=>r.productId&&Number(r.price)>0);
  if(!valid||new Set(priceRows.map(r=>r.productId)).size!==priceRows.length){
    setError("Select distinct products with positive agreed prices.");return;
  }
  if(effectiveTo<effectiveFrom){setError("Expiry date must be on or after the effective date.");return;}
  setBusy(true);setError("");
  const id=editingDraft?.id??crypto.randomUUID();
  const version=Math.max(0,...agreements.filter(a=>a.tender_reference===reference.trim()).map(a=>a.version))+1;
  const {error:recordError}=editingDraft
   ?await supabase.from("customer_agreements").update({
      effective_from:effectiveFrom,effective_to:effectiveTo,notes,
    }).eq("id",id).eq("status","Draft")
   :await supabase.from("customer_agreements").insert({
      id,customer_id:customer.id,tender_reference:reference.trim(),version,
      effective_from:effectiveFrom,effective_to:effectiveTo,notes,status:"Draft",
    });
  if(recordError){setError(recordError.message);setBusy(false);return;}
  if(!editingDraft?.document_path && file){
    const path=customer.id+"/"+id+"/"+crypto.randomUUID()+".pdf";
    const {error:uploadError}=await supabase.storage.from("customer-tenders").upload(path,file,{contentType:"application/pdf",upsert:false});
    if(uploadError){setError("Draft saved; upload failed. Resume this draft to retry: "+uploadError.message);setBusy(false);setOpen(false);onChange();return;}
    const {error:attachmentError}=await supabase.from("customer_agreements").update({document_path:path,document_name:file.name}).eq("id",id).eq("status","Draft");
    if(attachmentError){setError("PDF uploaded but not linked; contact administration: "+attachmentError.message);setBusy(false);setOpen(false);onChange();return;}
  }
  if(editingDraft){
    const {error:deleteError}=await supabase.from("customer_agreement_lines").delete().eq("agreement_id",id);
    if(deleteError){setError("Unable to replace draft prices: "+deleteError.message);setBusy(false);return;}
  }
  const {error:pricesError}=await supabase.from("customer_agreement_lines").insert(priceRows.map(row=>({
    agreement_id:id,product_id:row.productId,agreed_price_kes:Number(row.price),
  })));
  setBusy(false);onChange();
  if(pricesError){setError("Draft retained; resume to correct price lines: "+pricesError.message);setOpen(false);return;}
  setOpen(false);setEditingDraft(null);
  setNotice("Draft tender saved with its PDF and pricing schedule. A different authorized user must approve it.");
  setPriceRows([{productId:"",price:""}]);setFile(null);
 }
 return <div className="mt-3 space-y-3">
  {error&&<p role="alert" className="text-sm text-[var(--status-danger-fg)]">{error}</p>}
  {notice&&<p role="status" className="ui-meta">{notice}</p>}
  {agreements.length===0?<p className="ui-meta">No tender versions recorded. Create an agreement to establish institution-specific prices.</p>:
   agreements.map(agreement=><article key={agreement.id} className="border border-[var(--border-subtle)] p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-medium text-sm">{agreement.tender_reference} · v{agreement.version}</p><p className="ui-meta">{dateText(agreement.effective_from)} – {dateText(agreement.effective_to)}</p></div><StatusBadge status={agreement.status}/></div>
    <div className="mt-2 space-y-1">
     {lines.filter(line=>line.agreement_id===agreement.id).map(line=><div className="flex justify-between gap-3 text-xs" key={line.id}><span>{products.find(p=>p.id===line.product_id)?.name??line.product_id}</span><span className="font-mono">{kes(line.agreed_price_kes)}</span></div>)}
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
     {agreement.document_path&&<button type="button" className="ui-button ui-button-secondary" onClick={()=>void showDocument(agreement.document_path)}><FileText size={14}/> {agreement.document_name??"View PDF"}</button>}
     {agreement.status==="Draft"&&canEdit&&<><button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={()=>resumeDraft(agreement)}>Complete draft</button><button type="button" className="ui-button ui-button-primary" disabled={busy||!agreement.document_path||!lines.some(line=>line.agreement_id===agreement.id)} onClick={()=>void approve(agreement)}>Approve version</button></>}
    </div>
    {agreement.approved_at&&<p className="ui-meta mt-2">Approved {dateText(agreement.approved_at)}. Historical prices are locked.</p>}
   </article>)}
  <p className="ui-meta">Active agreements are visible in Documents. Approved prices apply to new orders for covered products and dates; old orders remain unchanged.</p>
  <Modal open={open} onClose={()=>{if(!busy){setOpen(false);setEditingDraft(null)}}} size="xl" title={editingDraft?"Complete tender draft":"New tender / amendment"} subtitle="Upload the signed PDF, define product rates, and request approval.">
   <form onSubmit={e=>void createAgreement(e)} className="space-y-4">
    {error&&<p role="alert" className="text-sm text-[var(--status-danger-fg)]">{error}</p>}
    <label className="ui-label block">Tender reference<input className="ui-field mt-1 w-full" required readOnly={!!editingDraft} value={reference} onChange={e=>setReference(e.target.value)}/></label>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="ui-label block">Effective from<input className="ui-field mt-1 w-full" type="date" required value={effectiveFrom} onChange={e=>setEffectiveFrom(e.target.value)}/></label>
     <label className="ui-label block">Effective to<input className="ui-field mt-1 w-full" type="date" required value={effectiveTo} onChange={e=>setEffectiveTo(e.target.value)}/></label>
    </div>
    <label className="ui-label block">Signed tender PDF<input className="ui-field mt-1 w-full" type="file" accept=".pdf,application/pdf" required={!editingDraft?.document_path} disabled={!!editingDraft?.document_path} onChange={e=>setFile(e.target.files?.[0]??null)}/><span className="ui-meta block mt-1">Private storage · PDF · 10 MB maximum</span></label>
    <label className="ui-label block">Amendment notes<textarea className="ui-field mt-1 w-full" rows={2} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
    <h3 className="ui-section-title">Agreed product prices</h3>
    {priceRows.map((row,i)=><div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px_auto]" key={i}>
     <label className="ui-label block">Product<select className="ui-field mt-1 w-full" value={row.productId} required onChange={e=>updateRow(i,{productId:e.target.value})}><option value="">Select product</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.unit}</option>)}</select></label>
     <label className="ui-label block">KES / unit<input className="ui-field mt-1 w-full" type="number" step=".01" min=".01" required value={row.price} onChange={e=>updateRow(i,{price:e.target.value})}/></label>
     <button type="button" className="ui-button ui-button-secondary self-end" disabled={priceRows.length===1} onClick={()=>setPriceRows(old=>old.filter((_,index)=>index!==i))}>Remove</button>
    </div>)}
    <button type="button" className="ui-button ui-button-secondary" onClick={()=>setPriceRows(old=>[...old,{productId:"",price:""}])}><Plus size={14}/> Add product</button>
    <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"><button type="button" disabled={busy} className="ui-button ui-button-secondary" onClick={()=>{setOpen(false);setEditingDraft(null)}}>Cancel</button><button type="submit" disabled={busy} className="ui-button ui-button-primary">{busy?"Saving…":editingDraft?"Update draft":"Save draft & PDF"}</button></div>
   </form>
  </Modal>
 </div>;
}
