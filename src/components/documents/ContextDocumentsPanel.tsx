"use client";
import {useCallback,useEffect,useMemo,useState,type FormEvent} from "react";
import Link from "next/link";
import {ChevronRight,FileText,Plus,RefreshCw,X,Upload} from "lucide-react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {useBos} from "@/lib/services/bos-context";
import {Card,EmptyState,Modal,StatusBadge} from "@/components/ui/primitives";
import {type DocumentModule,type DocumentRow,type WorkflowDocument,documentModules,
 documentUploadValid,workflowDocumentPath,fmtDocumentDate} from "./document-contract";

const db=createSupabaseBrowserClient();
type RecordOption={id:string;type:string;label:string};
type SourceRecord={id:string;[key:string]:unknown};
const snapshots:Partial<Record<DocumentModule,Array<{table:string;number:string;type:string;category:string;date:string;status:string}>>>={
 procurement:[{table:"purchase_orders",number:"po_number",type:"purchase_order",category:"Purchase order record",date:"created_at",status:"status"}],
 inventory:[{table:"goods_receipts",number:"receipt_number",type:"goods_receipt",category:"Goods received note record",date:"created_at",status:""}],
 deliveries:[{table:"delivery_pods",number:"id",type:"delivery_pod",category:"POD verification record",date:"recorded_at",status:"status"}],
 finance:[{table:"finance_customer_invoices",number:"invoice_number",type:"customer_invoice",category:"Issued invoice record",date:"issued_at",status:"status"},
 {table:"supplier_invoices",number:"invoice_ref",type:"supplier_invoice",category:"Supplier invoice reference",date:"created_at",status:""}],
};
const fmtSize=(n:number)=>n<1048576?Math.ceil(n/1024)+" KB":(n/1048576).toFixed(1)+" MB";

export function ContextDocumentsPanel({module,entityId,entityType}:{
 module:DocumentModule;entityId?:string;entityType?:string;
}){
 const {can,suppliers}=useBos();
 const settings=documentModules[module];
 const canView=can(settings.view);
 const canEdit=can(settings.manage)||(module==="finance"&&can("finance.issue_invoice"));
 const [rows,setRows]=useState<DocumentRow[]>([]);
 const [options,setOptions]=useState<RecordOption[]>([]);
 const [selectedId,setSelectedId]=useState<string|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [refresh,setRefresh]=useState(0);
 const [query,setQuery]=useState("");
 const [filter,setFilter]=useState("All");
 const [uploadOpen,setUploadOpen]=useState(false);
 const [busy,setBusy]=useState(false);
 const [file,setFile]=useState<File|null>(null);
 const [title,setTitle]=useState("");
 const [category,setCategory]=useState<string>(settings.categories[0]);
 const [notes,setNotes]=useState("");
 const [kind,setKind]=useState<string>(entityType??settings.kinds[0].type);
 const [linkedId,setLinkedId]=useState(entityId??"");
 const [supersedesId,setSupersedesId]=useState<string|null>(null);
 const [draftTitle,setDraftTitle]=useState("");
 const [draftCategory,setDraftCategory]=useState("");
 const [draftNotes,setDraftNotes]=useState("");
 const [retryFile,setRetryFile]=useState<File|null>(null);

 useEffect(()=>{setKind(entityType??settings.kinds[0].type);setLinkedId(entityId??"");setCategory(settings.categories[0])},[module,entityId,entityType,settings]);

 const load=useCallback(async()=>{
  if(!canView){setLoading(false);return;}
  setLoading(true);setError("");
  const request=db.from("workflow_documents").select("*").eq("module",module).order("created_at",{ascending:false}).limit(300);
  if(entityId)request.eq("entity_id",entityId);
  const [stored,...optionSets]=await Promise.all([
   request,...settings.kinds.map(async kind=>{
     const result=await db.from(kind.table).select("id,"+kind.display).limit(150);
     return {kind,result};
   }),
  ]);
  if(stored.error){setError("Documents could not be loaded: "+stored.error.message);setLoading(false);return;}
  const mapped:DocumentRow[]=((stored.data??[]) as WorkflowDocument[]).map(doc=>({
    id:doc.id,source:"attachment",title:doc.title,category:doc.category,entityId:doc.entity_id,
    entityType:doc.entity_type,status:doc.status,date:doc.created_at,
    filePath:doc.file_path,fileName:doc.file_name,bucket:"workflow-evidence",
    notes:doc.notes,editable:doc.status==="Draft",attachment:doc,
  }));
  const choices:RecordOption[]=[];
  for(const entry of optionSets){
   if(entry.result.error)continue;
   for(const record of (entry.result.data??[]) as unknown as SourceRecord[]){
    choices.push({type:entry.kind.type,id:String(record.id),label:String(record[entry.kind.display]??record.id)});
   }
  }
  if(module==="suppliers"){
   for(const supplier of suppliers){
    if(entityId&&supplier.id!==entityId)continue;
    for(const doc of supplier.documents??[]){
     mapped.push({id:"legacy:"+supplier.id+":"+doc.id,source:"legacy",title:doc.title,
      category:doc.category,entityId:supplier.id,entityType:"supplier",status:doc.status,
      date:doc.issueDate,filePath:null,fileName:null,bucket:null,
      notes:"Legacy supplier compliance metadata only. No actual file was uploaded by this record. Manage this reference in the supplier profile.",
      editable:false,href:"/suppliers?supplier="+encodeURIComponent(supplier.id)});
    }
   }
  }
  if(module==="customers"){
   const tq=db.from("customer_agreements").select("id,customer_id,tender_reference,version,status,document_path,document_name,created_at,effective_to").not("document_path","is",null).order("created_at",{ascending:false}).limit(250);
   if(entityId)tq.eq("customer_id",entityId);
   const tenderResult=await tq;
   if(!tenderResult.error){
    for(const tender of tenderResult.data??[]){
     mapped.push({id:"tender:"+tender.id,source:"tender",title:tender.tender_reference+" · Version "+tender.version,
      category:"Institutional tender",entityId:tender.customer_id,entityType:"customer",
      status:tender.status,date:tender.created_at,filePath:tender.document_path,
      fileName:tender.document_name,bucket:"customer-tenders",notes:"Agreement valid until "+tender.effective_to,
      editable:false,href:"/customers?customerId="+encodeURIComponent(tender.customer_id)});
    }
   }
  }
  let inaccessibleSources=0;
  for(const config of snapshots[module]??[]){
   const sourceResult=await db.from(config.table).select("*").order(config.date,{ascending:false}).limit(100);
   if(sourceResult.error){inaccessibleSources++;continue;}
   for(const record of (sourceResult.data??[]) as SourceRecord[]){
    mapped.push({id:"source:"+config.table+":"+record.id,source:"business",
      title:String(record[config.number]??record.id),category:config.category,
      entityId:String(record.id),entityType:config.type,
      status:String(config.status?record[config.status]??"Recorded":"Recorded"),
      date:String(record[config.date]??""),filePath:null,fileName:null,bucket:null,
      notes:"Authoritative workflow record, not an uploaded PDF. Open its owning module to take business actions.",
      editable:false,href:"/"+module,
    });
   }
  }
  if(inaccessibleSources)setError("Some workflow records are unavailable under your current permissions. Attached documents were loaded where authorized.");
  setRows(mapped.sort((a,b)=>b.date.localeCompare(a.date)));
  setOptions(choices);
  setLoading(false);
 },[canView,module,entityId,settings,suppliers]);
 useEffect(()=>{void load()},[load,refresh]);
 useEffect(()=>{const onFocus=()=>{if(document.visibilityState==="visible")setRefresh(x=>x+1)};window.addEventListener("focus",onFocus);return()=>window.removeEventListener("focus",onFocus)},[]);
 useEffect(()=>{
  if(!selectedId)return;
  const previous=document.body.style.overflow;
  document.body.style.overflow="hidden";
  const onEscape=(event:KeyboardEvent)=>{if(event.key==="Escape")setSelectedId(null)};
  document.addEventListener("keydown",onEscape);
  return()=>{document.body.style.overflow=previous;document.removeEventListener("keydown",onEscape)};
 },[selectedId]);
 const selected=rows.find(row=>row.id===selectedId)??null;
 const filtered=useMemo(()=>rows.filter(row=>{
  if(filter!=="All"&&row.source!==filter)return false;
  return [row.title,row.category,row.entityId,row.fileName??"",row.status].join(" ").toLowerCase().includes(query.trim().toLowerCase());
 }),[rows,filter,query]);
 const openVersion=(row:DocumentRow)=>{
  setSupersedesId(row.source==="attachment"?row.id:null);setTitle(row.title);
  setCategory(row.category);setNotes("");setFile(null);
  setKind(row.entityType);setLinkedId(row.entityId);
  setSelectedId(null);setUploadOpen(true);
 };
 const openNew=()=>{
  setSupersedesId(null);setTitle("");setCategory(settings.categories[0]);
  setNotes("");setFile(null);setKind(entityType??settings.kinds[0].type);
  setLinkedId(entityId??"");setUploadOpen(true);
 };
 const openFile=async(row:DocumentRow)=>{
  if(!row.bucket||!row.filePath){setError("No uploaded file is attached to this workflow record.");return;}
  const {data,error:err}=await db.storage.from(row.bucket).createSignedUrl(row.filePath,120);
  if(err||!data?.signedUrl){setError(err?.message??"Unable to securely open this file.");return;}
  window.open(data.signedUrl,"_blank","noopener,noreferrer");
 };
 async function upload(e:FormEvent){
  e.preventDefault();if(!canEdit||busy)return;
  if(!documentUploadValid(file)){setError("Select a PDF or PNG/JPEG/WebP image of 10 MB or less.");return;}
  if(!linkedId.trim()){setError("Choose an existing business record.");return;}
  setBusy(true);setError("");
  const id=crypto.randomUUID();
  const path=workflowDocumentPath(module,id,file!.name);
  const payload={
   id,module,entity_type:kind,entity_id:linkedId.trim(),title:title.trim(),category,
   notes:notes.trim(),file_path:path,file_name:file!.name,mime_type:file!.type,
   file_size_bytes:file!.size,supersedes_id:supersedesId,
  };
  const created=await db.from("workflow_documents").insert(payload).select("id").single();
  if(created.error){setBusy(false);setError(created.error.message);return;}
  const stored=await db.storage.from("workflow-evidence").upload(path,file!,{contentType:file!.type,upsert:false});
  setBusy(false);setUploadOpen(false);setFile(null);setRefresh(x=>x+1);
  if(stored.error){setError("Draft metadata saved, but file upload failed. Open the draft row to retry: "+stored.error.message);return;}
  setNotice("Evidence uploaded as a draft. It remains editable until an independent reviewer locks it.");
 }
 async function reviseDraft(e:FormEvent){
  e.preventDefault();if(!selected?.attachment||!canEdit||selected.status!=="Draft"||busy)return;
  setBusy(true);setError("");
  const result=await db.from("workflow_documents").update({
   title:draftTitle.trim(),category:draftCategory,notes:draftNotes.trim(),
  }).eq("id",selected.attachment.id).eq("status","Draft").select("id");
  setBusy(false);
  if(result.error||!result.data?.length){setError(result.error?.message??"Draft was not updated.");return;}
  setNotice("Draft metadata updated.");setRefresh(x=>x+1);setSelectedId(null);
 }
 async function retryUpload(){
  if(!selected?.attachment||!retryFile||!canEdit||busy)return;
  const original=selected.attachment;
  if(retryFile.name!==original.file_name||retryFile.type!==original.mime_type||
      retryFile.size!==original.file_size_bytes){
   setError("Choose the exact original file (name, type and size) to resume this draft.");return;
  }
  setBusy(true);
  const result=await db.storage.from("workflow-evidence").upload(original.file_path,retryFile,{contentType:retryFile.type,upsert:false});
  setBusy(false);
  if(result.error){setError(result.error.message);return;}
  setRetryFile(null);setNotice("Original evidence file attached.");setRefresh(x=>x+1);
 }
 async function review(){
  if(!selected?.attachment||!canEdit||busy)return;
  if(!window.confirm("Review and lock this uploaded evidence? This does not approve any invoice, POD, tender or financial operation."))return;
  setBusy(true);setError("");
  const result=await db.rpc("review_workflow_document",{p_document_id:selected.attachment.id});
  setBusy(false);
  if(result.error){setError(result.error.message);return;}
  setNotice("Evidence reviewed and locked. Related business transactions remain unchanged.");
  setSelectedId(null);setRefresh(x=>x+1);
 }
 if(!canView)return <EmptyState title="Documents access restricted" description="Your role does not have permission to view this workflow."/>;
 return <section className="space-y-4" aria-label={settings.label}>
  <div className="flex flex-wrap items-start justify-between gap-3">
   <div><h2 className="ui-section-title">{settings.label}</h2><p className="ui-meta mt-1">Documents are managed here with their business records. Review locks evidence; transaction approvals remain in their originating workflows.</p></div>
   <div className="flex gap-2"><button type="button" className="ui-button ui-button-secondary" onClick={()=>setRefresh(x=>x+1)}><RefreshCw size={15}/> Refresh</button>
    {canEdit&&<button type="button" className="ui-button ui-button-primary" onClick={openNew}><Plus size={16}/> Add document</button>}</div>
  </div>
  {notice&&<p role="status" className="ui-meta">{notice}</p>}
  {error&&<p role="alert" className="border border-[var(--border-subtle)] p-3 text-sm text-[var(--status-danger-fg)]">{error}</p>}
  <div className="flex flex-wrap items-center gap-3">
   <label className="flex-1 min-w-[180px]"><span className="sr-only">Search documents</span><input className="ui-field w-full" placeholder="Search title, reference or category" value={query} onChange={e=>setQuery(e.target.value)}/></label>
   <select className="ui-field" aria-label="Document source filter" value={filter} onChange={e=>setFilter(e.target.value)}>
    <option value="All">All records</option><option value="attachment">Attachments</option>
    <option value="tender">Tenders</option><option value="business">Workflow references</option><option value="legacy">Legacy metadata</option>
   </select>
   <span className="ui-meta">{filtered.length} records</span>
  </div>
  {(snapshots[module]?.length??0)>0&&<p className="ui-meta">Linked native workflow references show up to the latest 100 records per type. Attachments are independently stored and are not generated PDF copies of those records.</p>}
  {loading?<p role="status" className="ui-meta">Loading authorized documents…</p>
  :filtered.length===0?<EmptyState title="No documents found" description="Attachments and native workflow references for this module will appear here."/>
  :<Card padding="p-0" className="overflow-hidden"><div className="overflow-x-auto">
   <table className="ui-table min-w-[760px] w-full text-left">
    <thead><tr>{["Document","Type","Linked record","Status","Date",""].map(h=><th key={h} className="px-5 py-3">{h}</th>)}</tr></thead>
    <tbody className="divide-y divide-[var(--border-subtle)]">{filtered.map(row=>
     <tr key={row.id} tabIndex={0} role="button" aria-label={"Inspect "+row.title}
      className="group cursor-pointer hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]"
      onClick={()=>{setSelectedId(row.id);setDraftTitle(row.title);setDraftCategory(row.category);setDraftNotes(row.notes);setRetryFile(null);}}
      onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();setSelectedId(row.id);setDraftTitle(row.title);setDraftCategory(row.category);setDraftNotes(row.notes)}}}>
      <td className="px-5 py-4"><div className="font-medium">{row.title}</div><div className="ui-meta">{row.fileName??"No attached file"}</div></td>
      <td className="px-5 py-4 text-sm">{row.category}</td>
      <td className="px-5 py-4 font-mono text-xs">{row.entityId}</td>
      <td className="px-5 py-4"><StatusBadge status={row.status}/></td>
      <td className="px-5 py-4 whitespace-nowrap text-sm">{fmtDocumentDate(row.date)}</td>
      <td className="px-5 py-4"><ChevronRight className="size-4 transition-transform group-hover:translate-x-1"/></td>
     </tr>)}</tbody>
   </table>
  </div></Card>}

  {selected&&<div className="fixed inset-0 z-[75] flex justify-end" role="presentation">
   <div className="absolute inset-0 bg-black/40" onClick={()=>setSelectedId(null)} aria-hidden="true"/>
   <aside role="dialog" aria-modal="true" aria-label={"Document details: "+selected.title}
    className="relative flex h-full w-full max-w-xl flex-col overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xl">
    <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
     <div><p className="ui-meta">{selected.category} · {selected.source==="business"?"Workflow record":selected.source==="tender"?"Customer tender":selected.source==="legacy"?"Legacy metadata":"Attachment"}</p><h3 className="ui-section-title mt-1">{selected.title}</h3></div>
     <button type="button" autoFocus className="ui-button ui-button-secondary" aria-label="Close document details" onClick={()=>setSelectedId(null)}><X size={16}/></button>
    </div>
    <div className="space-y-5 p-5">
     <StatusBadge status={selected.status}/>
     <dl className="grid gap-3 text-sm">
      {[
       ["Linked record",selected.entityId],
       ["Record type",selected.entityType],
       ["Date",fmtDocumentDate(selected.date)],
       ["File",selected.fileName??"No uploaded file"],
       ["Size",selected.attachment?fmtSize(selected.attachment.file_size_bytes):"Not applicable"],
       ["Source",selected.source==="business"?"Authoritative workflow record":selected.source==="tender"?"Institutional tender storage":"Private file attachment"],
      ].map(([label,value])=><div key={label} className="border-b border-[var(--border-subtle)] pb-2"><dt className="ui-meta">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}
     </dl>
     {selected.notes&&<p className="text-sm text-[var(--text-secondary)]">{selected.notes}</p>}
     <div className="flex flex-wrap gap-2">
      {selected.filePath&&<button type="button" className="ui-button ui-button-primary" onClick={()=>void openFile(selected)}><FileText size={15}/> View uploaded file</button>}
      {selected.href&&<Link className="ui-button ui-button-secondary" href={selected.href}>{selected.source==="tender"?"Open customer":"Open workflow"}</Link>}
      {canEdit&&selected.source==="attachment"&&selected.status==="Reviewed"&&<button type="button" className="ui-button ui-button-secondary" onClick={()=>openVersion(selected)}><Plus size={14}/> New version</button>}
     </div>
     {selected.source==="business"&&<p className="ui-meta">This is a live business record, not an uploaded PDF. Its lifecycle is managed in the originating module.</p>}
     {selected.source==="tender"&&<p className="ui-meta">Tender approval, amendments and agreed price changes are controlled in Customers.</p>}
     {selected.source==="legacy"&&<p className="ui-meta">Legacy compliance references contain metadata only. Use the supplier profile to edit or verify the reference; the Documents tab accepts new real files.</p>}
     {selected.attachment&&selected.status==="Draft"&&canEdit&&<>
      <form className="space-y-3 border-t border-[var(--border-subtle)] pt-4" onSubmit={e=>void reviseDraft(e)}>
       <h4 className="ui-section-title">Edit draft metadata</h4>
       <label className="ui-label block">Document title<input required minLength={3} maxLength={180} className="ui-field mt-1 w-full" value={draftTitle} onChange={e=>setDraftTitle(e.target.value)}/></label>
       <label className="ui-label block">Category<input required minLength={2} maxLength={100} className="ui-field mt-1 w-full" value={draftCategory} onChange={e=>setDraftCategory(e.target.value)}/></label>
       <label className="ui-label block">Notes<textarea className="ui-field mt-1 w-full" maxLength={2000} rows={3} value={draftNotes} onChange={e=>setDraftNotes(e.target.value)}/></label>
       <button type="submit" className="ui-button ui-button-secondary" disabled={busy}>Save draft changes</button>
      </form>
      <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
       <h4 className="ui-section-title">Evidence verification</h4>
       <p className="ui-meta">Evidence review permanently locks this file and metadata. It does not approve any business transaction. An independent authorized reviewer is required.</p>
       <button className="ui-button ui-button-primary" type="button" disabled={busy} onClick={()=>void review()}>Review & lock evidence</button>
      </div>
      <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
       <h4 className="ui-section-title">Recover interrupted upload</h4>
       <p className="ui-meta">Only the original file with matching name, type and size can be uploaded to a draft missing its file.</p>
       <input className="ui-field w-full" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={e=>setRetryFile(e.target.files?.[0]??null)}/>
       <button type="button" className="ui-button ui-button-secondary" disabled={!retryFile||busy} onClick={()=>void retryUpload()}><Upload size={15}/> Resume upload</button>
      </div>
     </>}
     {selected.status==="Reviewed"&&<p className="ui-meta">Reviewed evidence is immutable. Create a new version instead of replacing its file.</p>}
    </div>
   </aside>
  </div>}
  <Modal open={uploadOpen} title={supersedesId?"New document version":"Attach a document"} subtitle="File evidence is private and linked to an existing business record." onClose={()=>{if(!busy)setUploadOpen(false)}} size="xl">
   <form onSubmit={e=>void upload(e)} className="space-y-4">
    <label className="ui-label block">Linked record type
     <select className="ui-field mt-1 w-full" value={kind} disabled={!!entityType||!!supersedesId} onChange={e=>{setKind(e.target.value);setLinkedId("")}}>
      {settings.kinds.map(v=><option key={v.type} value={v.type}>{v.type.replaceAll("_"," ")}</option>)}
     </select>
    </label>
    <label className="ui-label block">Business record
     <select className="ui-field mt-1 w-full" value={options.some(o=>o.id===linkedId&&o.type===kind)?linkedId:"__manual__"} disabled={!!entityId||!!supersedesId} onChange={e=>setLinkedId(e.target.value==="__manual__"?"":e.target.value)}>
      <option value="__manual__">Enter record ID manually</option>
      {options.filter(o=>o.type===kind).map(o=><option key={o.id} value={o.id}>{o.label} · {o.id}</option>)}
     </select>
    </label>
    {!entityId&&<label className="ui-label block">Record ID<input className="ui-field mt-1 w-full" value={linkedId} readOnly={!!supersedesId} required placeholder="Select above or enter the exact database ID" onChange={e=>setLinkedId(e.target.value)}/></label>}
    <label className="ui-label block">Title<input className="ui-field mt-1 w-full" required minLength={3} maxLength={180} value={title} onChange={e=>setTitle(e.target.value)}/></label>
    <label className="ui-label block">Category<select className="ui-field mt-1 w-full" value={category} onChange={e=>setCategory(e.target.value)}>
     {Array.from(new Set<string>([...settings.categories,category])).map(v=><option key={v}>{v}</option>)}
    </select></label>
    <label className="ui-label block">File<input type="file" className="ui-field mt-1 w-full" accept=".pdf,.png,.jpg,.jpeg,.webp" required onChange={e=>setFile(e.target.files?.[0]??null)}/><span className="ui-meta block mt-1">PDF or image · 10 MB maximum · no overwriting approved evidence</span></label>
    <label className="ui-label block">Notes<textarea className="ui-field mt-1 w-full" rows={3} maxLength={2000} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
    {supersedesId&&<p className="ui-meta">Previous document remains preserved. This will create a new draft version.</p>}
    <div className="sticky bottom-0 flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] py-3">
     <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={()=>setUploadOpen(false)}>Cancel</button>
     <button type="submit" className="ui-button ui-button-primary" disabled={busy||!file}>{busy?"Uploading…":"Save attachment"}</button>
    </div>
   </form>
  </Modal>
 </section>;
}
