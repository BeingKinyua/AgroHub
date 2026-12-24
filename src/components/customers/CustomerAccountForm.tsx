"use client";
import type {Dispatch,FormEvent,SetStateAction} from "react";
import type {CustomerFormData} from "./customer-model";

type Props={
 form:CustomerFormData;setForm:Dispatch<SetStateAction<CustomerFormData>>;
 zoneOptions:string[];addZone:boolean;setAddZone:(value:boolean)=>void;
 busy:boolean;editing:boolean;onSubmit:(event:FormEvent)=>void;onCancel:()=>void;
};
export function CustomerAccountForm({form,setForm,zoneOptions,addZone,setAddZone,busy,editing,onSubmit,onCancel}:Props){
 return <form onSubmit={onSubmit} className="flex min-h-full flex-col">
  <div className="flex-1 space-y-6 pb-5">
   <section aria-labelledby="customer-identity" className="space-y-3">
    <h3 id="customer-identity" className="ui-section-title">Identity & Type</h3>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="ui-label">Customer type<select className="ui-field mt-1 w-full" value={form.is_institutional?"Institutional":"Retail"} onChange={e=>setForm(f=>({...f,is_institutional:e.target.value==="Institutional",segment:e.target.value==="Institutional"?"School":"Retail"}))}><option>Institutional</option><option>Retail</option></select></label>
     <label className="ui-label">Lifecycle status<select className="ui-field mt-1 w-full" value={form.status} onChange={e=>setForm(f=>({...f,status:e.target.value}))}>{["Active","Pending","Suspended","Inactive","Paused","Archived"].map(v=><option key={v}>{v}</option>)}</select></label>
     <label className="ui-label">Operational flag<select className="ui-field mt-1 w-full" value={form.contract_status} onChange={e=>setForm(f=>({...f,contract_status:e.target.value}))}>{[...new Set([form.contract_status,"Active Contract","Active","Standard Terms","No Contract","Renewal Pending","Expired","Under Review","Suspended - Overdue"])].map(v=><option key={v}>{v}</option>)}</select></label>
     <label className="ui-label">Account name<input className="ui-field mt-1 w-full" required value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))}/></label>
     <label className="ui-label">Segment<select className="ui-field mt-1 w-full" value={form.segment} disabled={!form.is_institutional} onChange={e=>setForm(f=>({...f,segment:e.target.value}))}>{(form.is_institutional?["School","Hospital","Hotel","Restaurant","Corporate"]:["Retail"]).map(v=><option key={v}>{v}</option>)}</select></label>
    </div>
   </section>
   <section aria-labelledby="customer-contact" className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
    <h3 id="customer-contact" className="ui-section-title">Primary Contact</h3>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="ui-label">Contact<input className="ui-field mt-1 w-full" required value={form.contact_person} onChange={e=>setForm(f=>({...f,contact_person:e.target.value}))}/></label>
     <label className="ui-label">Phone<input className="ui-field mt-1 w-full" type="tel" inputMode="tel" placeholder="+254 7XX XXX XXX" required value={form.phone} onChange={e=>setForm(f=>({...f,phone:e.target.value}))}/><span className="ui-meta block mt-1">Use Kenyan +254 format (for example +254712345678).</span></label>
     <label className="ui-label sm:col-span-2">Email<input className="ui-field mt-1 w-full" type="email" required value={form.email} onChange={e=>setForm(f=>({...f,email:e.target.value}))}/></label>
    </div>
   </section>
   <section aria-labelledby="customer-fulfillment" className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
    <h3 id="customer-fulfillment" className="ui-section-title">Fulfillment & Cadence</h3>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="ui-label">County<input className="ui-field mt-1 w-full" required value={form.county} onChange={e=>setForm(f=>({...f,county:e.target.value}))}/></label>
     <div><label className="ui-label block">Delivery zone</label>
      {!addZone&&zoneOptions.length>0?<select className="ui-field mt-1 w-full" required value={zoneOptions.includes(form.delivery_zone)?form.delivery_zone:""} onChange={e=>{if(e.target.value==="__new__"){setAddZone(true);setForm(f=>({...f,delivery_zone:""}))}else setForm(f=>({...f,delivery_zone:e.target.value}))}}><option value="">Select a zone</option>{zoneOptions.map(v=><option key={v}>{v}</option>)}<option value="__new__">+ Add zone</option></select>:<div className="flex gap-2"><input className="ui-field mt-1 min-w-0 flex-1" placeholder="Enter delivery zone" required value={form.delivery_zone} onChange={e=>setForm(f=>({...f,delivery_zone:e.target.value}))}/>{zoneOptions.length>0&&<button type="button" className="ui-button ui-button-secondary" onClick={()=>setAddZone(false)}>Existing</button>}</div>}
     </div>
     <label className="ui-label">Cadence<select className="ui-field mt-1 w-full" value={form.recurring_cadence??"Ad-hoc"} onChange={e=>setForm(f=>({...f,recurring_cadence:e.target.value}))}>{["Daily","Twice Weekly","Weekly","Monthly","Ad-hoc"].map(v=><option key={v}>{v}</option>)}</select></label>
     {form.is_institutional&&<label className="ui-label">Tender reference<input className="ui-field mt-1 w-full" value={form.tender_reference??""} onChange={e=>setForm(f=>({...f,tender_reference:e.target.value||null}))}/><span className="ui-meta block mt-1">A reference does not create an approved contract. Upload and approve a tender from customer details.</span></label>}
    </div>
    <details className="border-t border-[var(--border-subtle)] pt-3"><summary className="cursor-pointer text-sm font-medium">Finance / Legacy (optional)</summary><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="ui-label">Payment terms<select className="ui-field mt-1 w-full" value={form.payment_terms} onChange={e=>setForm(f=>({...f,payment_terms:e.target.value}))}>{["Due on Receipt","Net 15","Net 30","Net 45","Net 60","Prepaid / M-Pesa"].map(v=><option key={v}>{v}</option>)}</select></label><label className="ui-label">Credit limit (KES)<input className="ui-field mt-1 w-full" type="number" min="0" step=".01" value={form.credit_limit_kes} onChange={e=>setForm(f=>({...f,credit_limit_kes:Number(e.target.value)}))}/></label></div></details>
   </section>
  </div>
  <div className="sticky bottom-0 z-10 -mx-1 flex shrink-0 justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 py-4">
   <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
   <button type="submit" className="ui-button ui-button-primary" disabled={busy}>{busy?"Saving…":editing?"Save changes":"Create customer"}</button>
  </div>
 </form>
}
