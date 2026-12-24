"use client";

import {useCallback,useEffect,useMemo,useState,type FormEvent} from "react";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import {Plus,Search,Download,ChevronRight,Archive,Phone,Copy,X,RefreshCw,FileText} from "lucide-react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {useBos} from "@/lib/services/bos-context";
import {useConfirmedOrderFeed} from "@/components/orders/useConfirmedOrderFeed";
import {Card,PageHeader,StatusBadge,Modal,EmptyState} from "@/components/ui/primitives";
import {CustomerTenderPanel} from "./CustomerTenderPanel";
import {type CustomerRecord,type CustomerAgreement,type CustomerAgreementLine,type CustomerTouchpoint,type CatalogProduct,
  type CustomerFormData,type OperationalCustomerMetric,freshCustomer,kes,dateText,cycleHealth,insightsFromOperational,eligibleOrder} from "./customer-model";

const supabase=createSupabaseBrowserClient();
const todayNairobi=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Nairobi"});
type SortKey="name"|"last"|"value"|"renewal";

export default function CustomersWorkspace(){
 const {can}=useBos();
 const canView=can("customers.view"),canEdit=can("customers.edit"),canCreate=can("customers.create");
 const params=useSearchParams();
 const {allOrders,ordersReady,ordersUnavailable,isLimited}=useConfirmedOrderFeed(canView);
 const [customers,setCustomers]=useState<CustomerRecord[]>([]);
 const [agreements,setAgreements]=useState<CustomerAgreement[]>([]);
 const [lines,setLines]=useState<CustomerAgreementLine[]>([]);
 const [touchpoints,setTouchpoints]=useState<CustomerTouchpoint[]>([]);
 const [products,setProducts]=useState<CatalogProduct[]>([]);
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState("");
 const [refreshKey,setRefreshKey]=useState(0);
 const [operational,setOperational]=useState<OperationalCustomerMetric[]>([]);
 const [operationalReady,setOperationalReady]=useState(false);
 const [tab,setTab]=useState<"customers"|"stats">("customers");
 const [selectedId,setSelectedId]=useState<string|null>(params.get("customerId"));
 const [filter,setFilter]=useState("All"),[zone,setZone]=useState("All"),[sort,setSort]=useState<SortKey>("name");
 const [search,setSearch]=useState(params.get("q")??"");
 const [period,setPeriod]=useState<30|90>(30);
 const [createOpen,setCreateOpen]=useState(false),[editOpen,setEditOpen]=useState(false);
 const [form,setForm]=useState<CustomerFormData>(freshCustomer);
 const [notice,setNotice]=useState("");
 const [touchOpen,setTouchOpen]=useState(false),[touchChannel,setTouchChannel]=useState("Call"),[touchNote,setTouchNote]=useState("");
 const [tenderOpen,setTenderOpen]=useState(false);

 const load=useCallback(async()=>{
   if(!canView){setLoading(false);return;}
   setLoading(true);setError("");
   const [c,a,l,t,p]=await Promise.all([
     supabase.from("customers").select("*").order("name"),
     supabase.from("customer_agreements").select("*").order("created_at",{ascending:false}),
     supabase.from("customer_agreement_lines").select("*"),
     supabase.from("customer_touchpoints").select("*").order("recorded_at",{ascending:false}).limit(500),
     supabase.from("products").select("id,name,sku,unit").eq("status","Active").order("name"),
   ]);
   if(c.error){setError(c.error.message);setLoading(false);return;}
   // New tables may be unavailable on a hosted DB until the migration is applied.
   if(a.error||l.error||t.error)setError("Customer records loaded, but the commercial agreement migration is not available here yet.");
   setCustomers((c.data??[]) as CustomerRecord[]);
   setAgreements((a.data??[]) as CustomerAgreement[]);
   setLines((l.data??[]) as CustomerAgreementLine[]);
   setTouchpoints((t.data??[]) as CustomerTouchpoint[]);
   setProducts((p.data??[]) as CatalogProduct[]);
   setLoading(false);
 },[canView]);
 useEffect(()=>{void load();},[load,refreshKey]);
 useEffect(()=>{const onRefresh=()=>setRefreshKey(v=>v+1);window.addEventListener("agrohub:orders-updated",onRefresh);return()=>window.removeEventListener("agrohub:orders-updated",onRefresh)},[]);
 useEffect(()=>{if(!selectedId)return;const close=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!editOpen&&!tenderOpen&&!touchOpen)setSelectedId(null)};window.addEventListener("keydown",close);return()=>window.removeEventListener("keydown",close)},[selectedId,editOpen,tenderOpen,touchOpen]);
 const selected=customers.find(c=>c.id===selectedId)??null;
 useEffect(()=>{const id=params.get("customerId");if(id)setSelectedId(id)},[params]);
 const today=todayNairobi();
 const canViewOrders=can("orders.view");
 useEffect(()=>{
   if(!canView||!canViewOrders){setOperationalReady(false);return;}
   let active=true;setOperationalReady(false);
   const get=async()=>{
     const {data,error:err}=await supabase.rpc("get_customer_operational_snapshot",{p_days:period});
     if(!active)return;
     if(err||!data?.customers){setOperationalReady(false);setError(err?.message??"Customer metrics unavailable.");return;}
     setOperational(data.customers as OperationalCustomerMetric[]);setOperationalReady(true);
   };
   void get();return()=>{active=false};
 },[canView,canViewOrders,period,refreshKey]);
 const insights=useMemo(()=>insightsFromOperational(customers,operational,today,period),[customers,operational,today,period]);
 const dates=useMemo(()=>new Map(customers.map(c=>[c.id,insights.byId.get(c.id)?.lastOrderDate??null])),[customers,insights]);
 const values=useMemo(()=>new Map(insights.sums.map(s=>[s.id,s.total])),[insights]);
 const currentAgreement=(id:string)=>agreements.filter(a=>a.customer_id===id&&a.status==="Active").sort((a,b)=>a.effective_to.localeCompare(b.effective_to))[0];
 const renewal=(id:string)=>currentAgreement(id)?.effective_to??null;
 const renewalSoon=(id:string)=>{const end=renewal(id);if(!end)return false;const days=(Date.parse(end+"T12:00:00Z")-Date.parse(today+"T12:00:00Z"))/86400000;return days<=45;};
 const zoneOptions=[...new Set(customers.map(c=>c.delivery_zone).filter(Boolean))].sort();
 const filtered=customers.filter(c=>{
   const term=search.trim().toLowerCase();
   if(term&&![c.name,c.id,c.segment,c.contact_person,c.delivery_zone,c.tender_reference??""].some(s=>s.toLowerCase().includes(term)))return false;
   if(zone!=="All"&&c.delivery_zone!==zone)return false;
   if(filter==="Institutional"&&!c.is_institutional||filter==="Retail"&&c.is_institutional)return false;
   if(filter==="Renewal Due"&&!renewalSoon(c.id))return false;
   if(filter==="Off-cycle"&&cycleHealth(c.recurring_cadence,dates.get(c.id)??null,today)!=="Off-cycle")return false;
   if(filter==="New buyer"&&!insights.byId.get(c.id)?.firstOrderDate)return false;
   if(filter==="New buyer"&&Date.parse(insights.byId.get(c.id)!.firstOrderDate!+"T12:00:00Z") < Date.parse(today+"T12:00:00Z")-(period-1)*86400000)return false;
   if(filter==="Top 3"&&!insights.sums.sort((a,b)=>b.total-a.total).slice(0,3).some(s=>s.id===c.id))return false;
   if(filter==="Archived"&&c.status!=="Archived")return false;
   if(filter!=="Archived"&&c.status==="Archived")return false;
   return true;
 }).sort((a,b)=>sort==="value"?(values.get(b.id)??0)-(values.get(a.id)??0)
   :sort==="last"?(dates.get(b.id)??"").localeCompare(dates.get(a.id)??"")
   :sort==="renewal"?(renewal(a.id)??"9999").localeCompare(renewal(b.id)??"9999")
   :a.name.localeCompare(b.name));
 const startCreate=()=>{setForm(freshCustomer());setCreateOpen(true)};
 const startEdit=()=>{if(!selected)return;setForm({
   name:selected.name,segment:selected.segment,is_institutional:selected.is_institutional,contact_person:selected.contact_person,
   email:selected.email,phone:selected.phone,county:selected.county,delivery_zone:selected.delivery_zone,
   payment_terms:selected.payment_terms,credit_limit_kes:selected.credit_limit_kes,
   contract_status:selected.contract_status,tender_reference:selected.tender_reference,
   recurring_cadence:selected.recurring_cadence,status:selected.status,
 });setEditOpen(true)};
 async function saveCustomer(event:FormEvent,editing:boolean){
  event.preventDefault();if(busy)return;setBusy(true);setError("");
  const input={...form,segment:form.is_institutional?form.segment:"Retail",
   tender_reference:form.is_institutional?form.tender_reference:null,
   recurring_cadence:form.is_institutional?form.recurring_cadence:"Ad-hoc"};
  const result=editing&&selected
   ?await supabase.from("customers").update(input).eq("id",selected.id).select("id").single()
   :await supabase.from("customers").insert({...input,id:(input.is_institutional?"INST-":"RET-")+crypto.randomUUID()}).select("id").single();
  setBusy(false);
  if(result.error){setError(result.error.message);return;}
  setNotice(editing?"Customer account updated.":"Customer account created.");
  setEditOpen(false);setCreateOpen(false);setRefreshKey(v=>v+1);
 }
 async function archiveCustomer(){
  if(!selected||!canEdit||busy||!window.confirm("Archive this account? Historical orders and invoices will remain intact."))return;
  setBusy(true);
  const {error:err}=await supabase.from("customers").update({status:"Archived"}).eq("id",selected.id);
  setBusy(false);if(err){setError(err.message);return;}
  setNotice("Customer archived; historical records preserved.");setSelectedId(null);setRefreshKey(v=>v+1);
 }
 async function logTouchpoint(e:FormEvent){
  e.preventDefault();if(!selected||!canEdit||busy)return;setBusy(true);
  const {error:err}=await supabase.from("customer_touchpoints").insert({customer_id:selected.id,channel:touchChannel,note:touchNote.trim()});
  setBusy(false);if(err){setError(err.message);return;}
  setTouchOpen(false);setTouchNote("");setNotice("Touchpoint recorded.");setRefreshKey(v=>v+1);
 }
 const exportCsv=()=>{
  const header=["ID","Name","Segment","Contact","Phone","Zone","Cadence","Last order","30/90d order value","Status"];
  const rows=filtered.map(c=>[c.id,c.name,c.segment,c.contact_person,c.phone,c.delivery_zone,c.recurring_cadence??"",dates.get(c.id)??"",values.get(c.id)??0,c.status]);
  const safe=(v:unknown)=>{let t=String(v??"");if(/^[=+\-@\t\r]/.test(t))t="'"+t;return '"'+t.replaceAll('"','""')+'"'};
  const csv=[header,...rows].map(row=>row.map(safe).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");link.href=url;link.download="agrohub-customers.csv";link.click();URL.revokeObjectURL(url);
 };
 if(!canView)return <EmptyState title="Customer access restricted" description="Your current role cannot view customer records."/>;
 return <div className="space-y-5">
  <PageHeader title="Customers" description="Customer relationships, purchasing patterns and commercial agreements."
   actions={<div className="flex flex-wrap gap-2"><button className="ui-button ui-button-secondary" onClick={()=>setRefreshKey(v=>v+1)} type="button"><RefreshCw size={15}/> Refresh</button>{canCreate&&<button className="ui-button ui-button-primary" onClick={startCreate} type="button"><Plus size={16}/> Add Customer</button>}</div>}/>
  {notice&&<p role="status" className="ui-meta">{notice}</p>}
  {error&&<p role="alert" className="rounded-lg border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-secondary)]">{error}</p>}
  <nav aria-label="Customer module" className="flex gap-2 border-b border-[var(--border-subtle)] pb-3">
   {(["customers","stats"] as const).map(item=><button key={item} type="button" className="ui-tab" aria-current={tab===item?"page":undefined} onClick={()=>setTab(item)}>{item==="customers"?"Customers":"Stats"}</button>)}
  </nav>
  {loading?<p role="status" className="ui-meta">Loading persistent customer records…</p>:tab==="stats"?
   <CustomerStats customers={customers} insights={insights} period={period} setPeriod={setPeriod} reliable={operationalReady} onFilter={(next)=>{setFilter(next);setTab("customers")}}/>
  :<>
   <div className="flex flex-wrap items-center justify-between gap-3"><p className="ui-meta">{filtered.length} accounts · {customers.filter(c=>renewalSoon(c.id)).length} renewal dates due · {customers.filter(c=>cycleHealth(c.recurring_cadence,dates.get(c.id)??null,today)==="Off-cycle").length} off-cycle</p><button className="ui-button ui-button-secondary" onClick={exportCsv} type="button"><Download size={15}/> Export</button></div>
   {!operationalReady&&<p role="status" className="ui-meta">Full-history customer metrics are unavailable until the authenticated reporting read model responds.</p>}{isLimited&&<p className="ui-meta">Recent order links in the customer drawer show the latest 100 orders only; operational metrics use full history.</p>}
   <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
    <label className="relative"><span className="sr-only">Search customers</span><Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-[var(--text-secondary)]"/><input className="ui-field w-full pl-9" placeholder="Search customers, references or contacts" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <select aria-label="Customer quick filter" className="ui-field" value={filter} onChange={e=>setFilter(e.target.value)}>{["All","Institutional","Retail","Renewal Due","Off-cycle","New buyer","Top 3","Archived"].map(v=><option key={v}>{v}</option>)}</select>
    <select aria-label="Delivery zone" className="ui-field" value={zone} onChange={e=>setZone(e.target.value)}><option>All</option>{zoneOptions.map(v=><option key={v}>{v}</option>)}</select>
    <select aria-label="Sort customers" className="ui-field" value={sort} onChange={e=>setSort(e.target.value as SortKey)}><option value="name">Name</option><option value="last">Last order</option><option value="value">Order value</option><option value="renewal">Renewal date</option></select>
   </div>
   {filtered.length===0?<EmptyState title="No matching customers" description="Adjust filters or create a customer account."/>:<Card padding="p-0" className="overflow-hidden">
    <div className="overflow-x-auto"><table className="ui-table min-w-[1100px] w-full text-left">
     <thead><tr>{["Code","Customer","Contact","Delivery & cadence","Last delivery / health","Order value","Fill rate","Contract","Lifecycle / flag"].map(label=><th className="px-4 py-3" key={label}>{label}</th>)}</tr></thead>
     <tbody className="divide-y divide-[var(--border-subtle)]">{filtered.map(c=>{
      const health=cycleHealth(c.recurring_cadence,dates.get(c.id)??null,today);
      return <tr key={c.id} tabIndex={0} role="button" aria-label={"Open "+c.name} className="cursor-pointer hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]"
       onClick={()=>setSelectedId(c.id)} onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();setSelectedId(c.id)}}}>
       <td className="px-4 py-4 font-mono text-xs text-[var(--brand-accent)]">{c.id}</td>
       <td className="px-4 py-4"><div className="font-medium">{c.name}</div><div className="ui-meta">{c.is_institutional?"Institutional":"Retail"} · {c.segment}</div></td>
       <td className="px-4 py-4"><div>{c.contact_person}</div><div className="flex items-center gap-2"><a className="ui-meta underline" href={"tel:"+c.phone} onClick={e=>e.stopPropagation()}>{c.phone}</a><button type="button" className="ui-button ui-button-ghost ui-button-compact" aria-label={"Copy phone for "+c.name} onClick={e=>{e.stopPropagation();void navigator.clipboard.writeText(c.phone).then(()=>setNotice("Phone copied.")).catch(()=>setNotice("Clipboard unavailable."))}}><Copy size={13}/></button></div></td>
       <td className="px-4 py-4"><div>{c.delivery_zone}</div><div className="ui-meta">{c.recurring_cadence??"Ad-hoc"}</div></td>
       <td className="px-4 py-4"><div>{dateText(insights.byId.get(c.id)?.lastVerifiedDeliveryDate??dates.get(c.id))}</div><div className="ui-meta">{health}{!insights.byId.get(c.id)?.lastVerifiedDeliveryDate?" · last order":" · verified POD"}</div></td>
       <td className="px-4 py-4 font-mono text-xs">{operationalReady?kes(values.get(c.id)??0):"Unavailable"}</td>
       <td className="px-4 py-4 text-xs text-[var(--text-secondary)]">{operationalReady&&insights.byId.get(c.id)?.fillRate!==null&&insights.byId.get(c.id)?.fillRate!==undefined?insights.byId.get(c.id)!.fillRate!.toFixed(1)+"%":"Unavailable"}</td>
       <td className="px-4 py-4"><div className="text-xs">{c.tender_reference??"Not applicable"}</div><div className="ui-meta">{dateText(renewal(c.id))}</div></td>
       <td className="px-4 py-4"><StatusBadge status={c.status}/><div className="ui-meta">{renewalSoon(c.id)?"Renewal due":health==="Off-cycle"?"Off-cycle":c.contract_status}</div></td>
      </tr>
     })}</tbody>
    </table></div>
   </Card>}
   <p className="ui-meta">Fill rate uses verified accepted quantities on persisted order lines. On-time performance remains unavailable without agreed delivery-time targets.</p>
  </>}

  {selected&&<div className="fixed inset-0 z-[70] flex justify-end" role="presentation">
   <div className="absolute inset-0 bg-black/40" onClick={()=>setSelectedId(null)} aria-hidden="true"/>
   <aside role="dialog" aria-modal="true" aria-label={"Customer account "+selected.name} className="relative flex h-full w-full max-w-2xl flex-col overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xl">
    <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
     <div><p className="ui-meta font-mono">{selected.id}</p><h2 className="ui-section-title mt-1">{selected.name}</h2><p className="ui-meta">{selected.is_institutional?"Institutional":"Retail"} · {selected.segment}</p></div>
     <button type="button" className="ui-button ui-button-secondary" onClick={()=>setSelectedId(null)} aria-label="Close customer details"><X size={16}/></button>
    </div>
    <div className="space-y-6 p-5">
      <div className="flex flex-wrap gap-2"><StatusBadge status={selected.status}/><StatusBadge status={selected.contract_status}/>{canEdit&&<button type="button" className="ui-button ui-button-secondary" onClick={startEdit}>Edit account</button>}{canEdit&&selected.status!=="Archived"&&<button className="ui-button ui-button-secondary" type="button" onClick={()=>void archiveCustomer()}><Archive size={14}/> Archive</button>}</div>
      <section><h3 className="ui-section-title mb-3">Account overview</h3><dl className="grid gap-3 sm:grid-cols-2">{[
       ["Primary contact",selected.contact_person],["Phone",selected.phone],["Email",selected.email],["Delivery location",selected.delivery_zone+", "+selected.county],
       ["Cadence",selected.recurring_cadence??"Ad-hoc"],["Last order",dateText(dates.get(selected.id))],
       ["Cycle health",cycleHealth(selected.recurring_cadence,dates.get(selected.id)??null,today)],
       ["Order value (period)",operationalReady?kes(values.get(selected.id)??0):"Unavailable"],
       ["Contract reference",selected.tender_reference??"Not applicable"],
       ["Payment terms",selected.payment_terms],
       ["Credit limit",kes(selected.credit_limit_kes)],["Account lifecycle",selected.status]
      ].map(([label,value])=><div key={label} className="border-b border-[var(--border-subtle)] pb-2"><dt className="ui-meta">{label}</dt><dd className="mt-1 text-sm font-medium">{value}</dd></div>)}</dl></section>
      <section><div className="flex items-center justify-between gap-3"><h3 className="ui-section-title">Orders</h3><Link className="ui-button ui-button-secondary" href={"/orders?customer="+encodeURIComponent(selected.name)}>View Orders <ChevronRight size={14}/></Link></div>
       <div className="mt-3 space-y-2">{allOrders.filter(o=>o.customerId===selected.id).slice(0,5).map(o=><Link className="flex justify-between gap-3 border-b border-[var(--border-subtle)] py-2 text-sm" href={"/orders/"+encodeURIComponent(o.id)} key={o.id}><span>{o.date} · {o.status}</span><strong>{kes(o.totalKes)}</strong></Link>)}{!allOrders.some(o=>o.customerId===selected.id)&&<p className="ui-meta">No orders found in the current read window.</p>}</div>
      </section>
      {selected.is_institutional&&<section><div className="flex items-center justify-between gap-3"><h3 className="ui-section-title">Tender agreements & prices</h3>{canEdit&&<button className="ui-button ui-button-secondary" onClick={()=>setTenderOpen(true)} type="button"><Plus size={14}/> New version</button>}</div>
       <CustomerTenderPanel key={selected.id} customer={selected} agreements={agreements.filter(a=>a.customer_id===selected.id)} lines={lines} products={products} canEdit={canEdit} onChange={()=>setRefreshKey(v=>v+1)} open={tenderOpen} setOpen={setTenderOpen}/>
      </section>}
      <section><div className="flex items-center justify-between gap-2"><h3 className="ui-section-title">Activity timeline</h3>{canEdit&&<button className="ui-button ui-button-secondary" onClick={()=>setTouchOpen(true)} type="button"><Plus size={14}/> Log touchpoint</button>}</div>
       <div className="mt-3 space-y-2">{touchpoints.filter(t=>t.customer_id===selected.id).slice(0,12).map(t=><div className="border-b border-[var(--border-subtle)] py-3" key={t.id}><p className="text-sm font-medium">{t.channel} · {dateText(t.recorded_at)}</p><p className="mt-1 text-sm text-[var(--text-secondary)]">{t.note}</p></div>)}{!touchpoints.some(t=>t.customer_id===selected.id)&&<p className="ui-meta">No touchpoints recorded yet.</p>}</div>
      </section>
      <section><h3 className="ui-section-title">Finance</h3><p className="ui-meta mb-2">Receivables and payments are managed by the authoritative Finance module.</p><Link className="ui-button ui-button-secondary" href="/finance">Open Finance</Link></section>
    </div>
   </aside>
  </div>}
  <Modal open={createOpen||editOpen} title={editOpen?"Edit customer account":"Create customer"} subtitle="Saved records are subject to database permissions." onClose={()=>{if(!busy){setCreateOpen(false);setEditOpen(false)}}} size="xl">
   <form onSubmit={e=>void saveCustomer(e,editOpen)} className="space-y-4">
    <label className="ui-label block">Customer type<select className="ui-field mt-1 w-full" value={form.is_institutional?"Institutional":"Retail"} onChange={e=>setForm(f=>({...f,is_institutional:e.target.value==="Institutional",segment:e.target.value==="Institutional"?"School":"Retail"}))}><option>Institutional</option><option>Retail</option></select></label>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="ui-label block">Account name<input className="ui-field mt-1 w-full" required value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))}/></label>
     <label className="ui-label block">Segment<select className="ui-field mt-1 w-full" value={form.segment} disabled={!form.is_institutional} onChange={e=>setForm(f=>({...f,segment:e.target.value}))}>{(form.is_institutional?["School","Hospital","Hotel","Restaurant","Corporate"]:["Retail"]).map(v=><option key={v}>{v}</option>)}</select></label>
     <label className="ui-label block">Contact<input className="ui-field mt-1 w-full" value={form.contact_person} required onChange={e=>setForm(f=>({...f,contact_person:e.target.value}))}/></label>
     <label className="ui-label block">Phone<input className="ui-field mt-1 w-full" required value={form.phone} onChange={e=>setForm(f=>({...f,phone:e.target.value}))}/></label>
     <label className="ui-label block">Email<input className="ui-field mt-1 w-full" type="email" required value={form.email} onChange={e=>setForm(f=>({...f,email:e.target.value}))}/></label>
     <label className="ui-label block">County<input className="ui-field mt-1 w-full" required value={form.county} onChange={e=>setForm(f=>({...f,county:e.target.value}))}/></label>
     <label className="ui-label block">Delivery zone<input className="ui-field mt-1 w-full" required value={form.delivery_zone} onChange={e=>setForm(f=>({...f,delivery_zone:e.target.value}))}/></label>
     <label className="ui-label block">Cadence<select className="ui-field mt-1 w-full" value={form.recurring_cadence??"Ad-hoc"} onChange={e=>setForm(f=>({...f,recurring_cadence:e.target.value}))}>{["Daily","Twice Weekly","Weekly","Monthly","Ad-hoc"].map(v=><option key={v}>{v}</option>)}</select></label>
     {form.is_institutional&&<label className="ui-label block">Tender reference<input className="ui-field mt-1 w-full" value={form.tender_reference??""} onChange={e=>setForm(f=>({...f,tender_reference:e.target.value||null}))}/></label>}
     <label className="ui-label block">Payment terms<select className="ui-field mt-1 w-full" value={form.payment_terms} onChange={e=>setForm(f=>({...f,payment_terms:e.target.value}))}>{["Due on Receipt","Net 15","Net 30","Net 45","Net 60","Prepaid / M-Pesa"].map(v=><option key={v}>{v}</option>)}</select></label>
     <label className="ui-label block">Credit limit (KES)<input className="ui-field mt-1 w-full" type="number" min="0" step=".01" value={form.credit_limit_kes} onChange={e=>setForm(f=>({...f,credit_limit_kes:Number(e.target.value)}))}/></label>
     <label className="ui-label block">Lifecycle status<select className="ui-field mt-1 w-full" value={form.status} onChange={e=>setForm(f=>({...f,status:e.target.value}))}>{["Active","Paused","Archived"].map(v=><option key={v}>{v}</option>)}</select></label>
    </div>
    <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"><button className="ui-button ui-button-secondary" type="button" disabled={busy} onClick={()=>{setCreateOpen(false);setEditOpen(false)}}>Cancel</button><button className="ui-button ui-button-primary" type="submit" disabled={busy}>{busy?"Saving…":editOpen?"Save changes":"Create customer"}</button></div>
   </form>
  </Modal>
  <Modal open={touchOpen} title="Log customer touchpoint" onClose={()=>{if(!busy)setTouchOpen(false)}}>
    <form onSubmit={e=>void logTouchpoint(e)} className="space-y-4">
     <label className="ui-label block">Channel<select className="ui-field mt-1 w-full" value={touchChannel} onChange={e=>setTouchChannel(e.target.value)}>{["Call","Email","Visit","Meeting","Other"].map(v=><option key={v}>{v}</option>)}</select></label>
     <label className="ui-label block">Interaction notes<textarea required minLength={3} maxLength={2000} className="ui-field mt-1 w-full" rows={4} value={touchNote} onChange={e=>setTouchNote(e.target.value)}/></label>
     <button type="submit" disabled={busy} className="ui-button ui-button-primary">Save touchpoint</button>
    </form>
  </Modal>
 </div>;
}

function CustomerStats({customers,insights,period,setPeriod,reliable,onFilter}:{
 customers:CustomerRecord[];
 insights:ReturnType<typeof insightsFromOperational>;period:30|90;setPeriod:(n:30|90)=>void;reliable:boolean;onFilter:(name:string)=>void;
}){
 const count=(n:number)=>reliable?n.toLocaleString("en-KE"):"Limited";
 const value=(n:number)=>reliable?kes(n):"Limited";
 return <section className="space-y-4" aria-label="Customer statistics">
  <div className="flex items-center justify-between gap-3"><p className="ui-meta">Full-history customer activity from persistent orders. {reliable?"Full-history reporting read model.":"Customer reporting is currently unavailable; no legacy estimates are shown."}</p><select aria-label="Reporting period" className="ui-field" value={period} onChange={e=>setPeriod(Number(e.target.value) as 30|90)}><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></div>
  <div className="grid gap-4 lg:grid-cols-2">
   <Card padding="p-5"><p className="ui-meta">Active buying accounts</p><p className="mt-3 text-3xl font-semibold">{count(insights.active)}</p><div className="mt-4 grid grid-cols-2 gap-3"><div className="border border-[var(--border-subtle)] p-3"><p className="ui-meta">Institutional</p><p className="text-xl font-semibold">{count(insights.institutional)}</p></div><div className="border border-[var(--border-subtle)] p-3"><p className="ui-meta">Retail</p><p className="text-xl font-semibold">{count(insights.retail)}</p></div></div></Card>
   <Card padding="p-5"><p className="ui-meta">Repeat / reorder rate</p><p className="mt-3 text-3xl font-semibold">{reliable?insights.repeatRate.toFixed(1)+"%":"Limited"}</p><p className="ui-meta mt-3">{count(insights.repeated)} accounts placed more than one order. Prior-cycle comparison requires complete historical reporting.</p></Card>
  </div>
  <div className="grid gap-4 lg:grid-cols-3">
   <button type="button" className="text-left" onClick={()=>onFilter("Top 3")}><Card padding="p-5"><p className="ui-meta">Top three order-value concentration</p><p className="mt-3 text-2xl font-semibold">{reliable?insights.top3Share.toFixed(1)+"%":"Limited"}</p><p className="ui-meta mt-2">Share of expected order value, not collected cash · View accounts</p></Card></button>
   <button type="button" className="text-left" onClick={()=>onFilter("New buyer")}><Card padding="p-5"><p className="ui-meta">New first-time buyers</p><p className="mt-3 text-2xl font-semibold">{count(insights.acquired)}</p><p className="ui-meta mt-2">First qualifying order in persistent history.</p></Card></button>
   <button type="button" className="text-left" onClick={()=>onFilter("Off-cycle")}><Card padding="p-5"><p className="ui-meta">Dormant / off-cycle</p><p className="mt-3 text-2xl font-semibold">{count(insights.dormant)}</p><p className="ui-meta mt-2">Cadence-based watchlist · View accounts</p></Card></button>
  </div>
  <Card padding="p-5"><h2 className="ui-section-title mb-4">Operational quick strip</h2><div className="grid gap-4 sm:grid-cols-4">
   <div><p className="ui-meta">Institutional average order value</p><p className="text-lg font-semibold">{reliable&&insights.institutionalAov!==null?kes(insights.institutionalAov):"Unavailable"}</p></div>
   <div><p className="ui-meta">Retail average order value</p><p className="text-lg font-semibold">{reliable&&insights.retailAov!==null?kes(insights.retailAov):"Unavailable"}</p></div>
   <div><p className="ui-meta">Institutional fill rate</p><p className="text-lg font-semibold">{reliable&&insights.institutionalFillRate!==null?insights.institutionalFillRate.toFixed(1)+"%":"Unavailable"}</p></div>
   <div><p className="ui-meta">Retail fill rate</p><p className="text-lg font-semibold">{reliable&&insights.retailFillRate!==null?insights.retailFillRate.toFixed(1)+"%":"Unavailable"}</p><p className="ui-meta">On-time rate awaits SLA times</p></div>
  </div></Card>
 </section>;
}
