"use client";
import {useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import type {FulfillmentLine} from "@/lib/features/fulfillment/contract";
import type {FulfillmentSourcingSnapshot} from "@/lib/features/fulfillment/sourcing-contract";

const endpoint="/api/bos/fulfillment/sourcing";
const input="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-sm text-[var(--text-primary)]";
const button="rounded-xl bg-[var(--text-primary)] px-4 py-2.5 text-sm font-medium text-[var(--surface)] disabled:opacity-50";
const secondary="rounded-xl border border-[var(--border-subtle)] px-4 py-2.5 text-sm";
const number=(n:number|undefined)=>Number(n??0).toLocaleString("en-KE",{maximumFractionDigits:3});
const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);

export function DirectSourcingPanel({orderId,lines,onCommitted}:{
 orderId:string;lines:FulfillmentLine[];onCommitted:()=>void;
}){
 const [snapshot,setSnapshot]=useState<FulfillmentSourcingSnapshot|null>(null);
 const [loading,setLoading]=useState(false);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState<{error:boolean;text:string}|null>(null);
 const [lineId,setLineId]=useState("");
 const [supplierId,setSupplierId]=useState("");
 const [requestedQty,setRequestedQty]=useState("");
 const [expectedDate,setExpectedDate]=useState(date(2));
 const [selectedPO,setSelectedPO]=useState("");
 const [selectedPOLine,setSelectedPOLine]=useState("");
 const [receiptQty,setReceiptQty]=useState("");
 const [receiptRef,setReceiptRef]=useState("");
 const [invoiceRef,setInvoiceRef]=useState("");
 const [dueDate,setDueDate]=useState(date(20));
 const pending=useRef<{signature:string;key:string}|null>(null);
 const [refreshVersion,setRefreshVersion]=useState(0);
 useEffect(()=>{
  if(!orderId){setSnapshot(null);return;}
  const abort=new AbortController();
  setLoading(true);
  void fetch(endpoint+"?orderId="+encodeURIComponent(orderId),{
   cache:"no-store",credentials:"same-origin",signal:abort.signal,
  }).then(async r=>{
   const data=await r.json() as FulfillmentSourcingSnapshot & {error?:string};
   if(!r.ok||!data.ok)throw new Error(data.error??"Supplier purchasing unavailable.");
   return data;
  }).then(data=>{
   if(!abort.signal.aborted){
    setSnapshot(data);
    setLineId(prev=>lines.some(l=>l.id===prev)?prev:lines[0]?.id??"");
    setSupplierId(prev=>data.suppliers.some(s=>s.id===prev)?prev:data.suppliers[0]?.id??"");
    setSelectedPO(prev=>data.purchaseOrders.some(p=>p.id===prev)?prev:data.purchaseOrders[0]?.id??"");
   }
  }).catch(err=>{
   if(!abort.signal.aborted){
    setSnapshot(null);
    setNotice({error:true,text:err instanceof Error?err.message:"Sourcing unavailable."});
   }
  }).finally(()=>{if(!abort.signal.aborted)setLoading(false)});
  return()=>abort.abort();
 },[orderId,lines,refreshVersion]);
 const line=lines.find(l=>l.id===lineId)??lines[0];
 const eligibleOfferings=useMemo(()=>snapshot?.offerings.filter(o=>
  o.product_id===line?.productId && o.supplier_id===supplierId)??[],
 [snapshot,line?.productId,supplierId]);
 const offering=eligibleOfferings[0];
 const availableQty=Number(line?.unallocatedQty??0);
 const requested=Number(requestedQty||availableQty);
 const minOrder=Number(offering?.min_order_qty??0);
 const canCreate=Boolean(line&&supplierId&&offering&&requested>0&&
  requested>=minOrder&&requested<=availableQty);
 const purchaseOrder=snapshot?.purchaseOrders.find(po=>po.id===selectedPO);
 const poLines=snapshot?.purchaseOrderLines.filter(l=>l.purchase_order_id===selectedPO)??[];
 const poLine=poLines.find(l=>l.id===selectedPOLine)??poLines[0];
 const totalReceived=snapshot?.receipts.filter(r=>r.purchase_order_line_id===poLine?.id)
  .reduce((n,r)=>n+Number(r.received_quantity),0)??0;
 const open=Number(poLine?.ordered_quantity??0)-totalReceived;

 async function submit(payload:Record<string,unknown>){
  if(busy)return;
  const signature=JSON.stringify(payload);
  const key=pending.current?.signature===signature?pending.current.key:crypto.randomUUID();
  pending.current={signature,key};
  setBusy(true);setNotice(null);
  try{
   const response=await fetch(endpoint,{
    method:"POST",headers:{"Content-Type":"application/json"},
    credentials:"same-origin",body:JSON.stringify({...payload,idempotencyKey:key}),
   });
   const result=await response.json() as{
    ok:boolean;result?:Record<string,unknown>;error?:string;retryable?:boolean;
   };
   if(!response.ok||!result.ok){
    if(result.retryable===false)pending.current=null;
    throw new Error(result.error??"Sourcing transaction not committed.");
   }
   pending.current=null;
   setNotice({error:false,text:"Supplier transaction committed: "+JSON.stringify(result.result)});
   setRefreshVersion(v=>v+1);
   onCommitted();
  }catch(err){
   setNotice({error:true,text:
    (err instanceof Error?err.message:"Unable to confirm sourcing transaction.")+
    " Retry unchanged values if the result is uncertain; the idempotency key is retained.",
   });
  }finally{setBusy(false)}
 }
 async function procure(e:FormEvent){
  e.preventDefault();
  if(!line||!offering||!canCreate)return;
  await submit({
   action:"create_direct_pr",orderId,supplierId,expectedDate,
   lines:[{product_id:line.productId,customer_order_line_id:line.id,
    quantity:requested,unit_cost_kes:Number(offering.current_cost_kes)}],
  });
 }
 async function receipt(e:FormEvent){
  e.preventDefault();
  if(!poLine||!purchaseOrder)return;
  await submit({
   action:"receive_direct_goods",purchaseOrderId:purchaseOrder.id,
   receiptDate:date(0),receiptRef:receiptRef.trim(),
   supplierInvoiceRef:invoiceRef.trim(),dueDate,
   lines:[{purchase_order_line_id:poLine.id,
    quantity:Number(receiptQty),unit_cost_kes:Number(poLine.quoted_unit_cost_kes)}],
  });
 }
 return <div className="space-y-4">
  <div className="flex items-center justify-between gap-3">
   <div><h2 className="text-lg font-semibold">Direct supplier sourcing</h2>
    <p className="text-sm text-[var(--text-secondary)]">
     Supplier collections do not enter warehouse batches. Receipts create verified fulfillment sources.
    </p></div>
   <button type="button" className={secondary} disabled={loading||busy}
    onClick={()=>setRefreshVersion(x=>x+1)}>{loading?"Loading…":"Refresh sourcing"}</button>
  </div>
  {notice&&<p role={notice.error?"alert":"status"}
   className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm">{notice.text}</p>}
  {loading&&<p role="status" className="text-sm">Loading persisted suppliers and purchase orders…</p>}
  {!snapshot?(!loading&&<p className="text-sm text-[var(--text-secondary)]">
   Direct procurement records are available to roles with procurement.view permission.
  </p>):<div className="grid gap-4 lg:grid-cols-2">
   <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-4">
    <h3 className="font-semibold">Request direct supplier goods</h3>
    <form onSubmit={e=>void procure(e)} className="space-y-3">
     <label className="block space-y-1 text-xs">Customer order line
      <select className={input} value={line?.id??""}
       onChange={e=>{setLineId(e.target.value);setRequestedQty("");}}>
       {lines.map(l=><option key={l.id} value={l.id}>
        {l.productName} · {number(l.unallocatedQty)} {l.unit} unallocated
       </option>)}
      </select>
     </label>
     <label className="block space-y-1 text-xs">Active supplier
      <select className={input} value={supplierId} onChange={e=>setSupplierId(e.target.value)}>
       {snapshot.suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
     </label>
     {offering?<p className="text-xs text-[var(--text-secondary)]">
       Supplier quote: KES {number(offering.current_cost_kes)} / unit ·
       MOQ {number(offering.min_order_qty)} · Availability: {offering.availability}
      </p>:<p className="text-xs text-[var(--text-secondary)]">
       No active offering for this product and supplier. Add it in Suppliers before buying.
      </p>}
     <label className="block space-y-1 text-xs">Direct quantity
      <input className={input} type="number" step=".001" min={minOrder||".001"}
       max={availableQty||undefined} required
       value={requestedQty} placeholder={availableQty?String(availableQty):"0"}
       onChange={e=>setRequestedQty(e.target.value)}/>
     </label>
     {availableQty<minOrder&&<p className="text-xs">
      Only {number(availableQty)} {line?.unit} remain, below this supplier&apos;s
      {number(minOrder)} minimum. Consider warehouse sourcing or another approved supplier.
     </p>}
     <label className="block space-y-1 text-xs">Expected collection date
      <input className={input} type="date" value={expectedDate}
       onChange={e=>setExpectedDate(e.target.value)} required/>
     </label>
     <button className={button} disabled={busy||!canCreate}>Create direct purchase request</button>
     <p className="text-xs text-[var(--text-secondary)]">
      High-value requests may require approval before a purchase order is issued.
     </p>
    </form>
   </section>
   <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-4">
    <h3 className="font-semibold">Verify supplier collection</h3>
    {snapshot.purchaseOrders.length===0?
     <p className="text-sm text-[var(--text-secondary)]">
      No issued direct purchase orders yet. Approved purchase requests appear here when converted.
     </p>:
     <form onSubmit={e=>void receipt(e)} className="space-y-3">
      <label className="block space-y-1 text-xs">Direct purchase order
       <select className={input} value={selectedPO}
        onChange={e=>{setSelectedPO(e.target.value);setSelectedPOLine("");setReceiptQty("");}}>
        {snapshot.purchaseOrders.map(po=><option key={po.id} value={po.id}>
         {po.po_number} · {po.supplier_name} · {po.status}
        </option>)}
       </select>
      </label>
      <label className="block space-y-1 text-xs">Product line
       <select className={input} value={poLine?.id??""}
        onChange={e=>{setSelectedPOLine(e.target.value);setReceiptQty("");}}>
        {poLines.map(pl=><option key={pl.id} value={pl.id}>
         {pl.product_name} · {number(pl.ordered_quantity)}
        </option>)}
       </select>
      </label>
      <p className="text-xs">Ordered: {number(poLine?.ordered_quantity)} ·
       Previously received: {number(totalReceived)} ·
       Outstanding: {number(open)}</p>
      <label className="block space-y-1 text-xs">Collected quantity
       <input className={input} required type="number" step=".001" min=".001"
        max={open>0?open:undefined} value={receiptQty}
        onChange={e=>setReceiptQty(e.target.value)}/>
      </label>
      <label className="block space-y-1 text-xs">Supplier delivery reference
       <input className={input} required minLength={2} value={receiptRef}
        onChange={e=>setReceiptRef(e.target.value)}/>
      </label>
      <label className="block space-y-1 text-xs">Supplier invoice reference
       <input className={input} required minLength={2} value={invoiceRef}
        onChange={e=>setInvoiceRef(e.target.value)}/>
      </label>
      <label className="block space-y-1 text-xs">Supplier invoice due date
       <input className={input} type="date" value={dueDate}
        onChange={e=>setDueDate(e.target.value)} required/>
      </label>
      <button className={button} type="submit"
       disabled={busy||!poLine||open<=0||Number(receiptQty)<=0||
        Number(receiptQty)>open||!receiptRef.trim()||!invoiceRef.trim()}>
       Verify collected goods
      </button>
      <p className="text-xs text-[var(--text-secondary)]">
       Receipt creates a supplier payable and an auditable fulfillment source.
       It never increases warehouse stock.
      </p>
     </form>}
    <Link href="/suppliers" className={secondary}>Supplier master data</Link>
   </section>
  </div>}
 </div>;
}
