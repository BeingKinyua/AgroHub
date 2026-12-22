"use client";
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import type {
 FinanceActionInput,FinanceSnapshot,FinanceInvoice,
 FinanceStatement,
} from "@/lib/features/finance/contract";

type Section="finance"|"invoices"|"payments";
type PayMethod="M-Pesa Paybill"|"M-Pesa Till"|"Bank EFT / RTGS"|
 "Corporate Cheque"|"Cash"|"Other";
const endpoint="/api/bos/finance";
const money=(value:number|undefined|null)=>"KES "+
 Number(value??0).toLocaleString("en-KE",{minimumFractionDigits:2,maximumFractionDigits:2});
const n=(value:number|undefined|null)=>Number(value??0).toLocaleString("en-KE",{maximumFractionDigits:3});
const dateToday=()=>new Intl.DateTimeFormat("sv-SE",{
 timeZone:"Africa/Nairobi",year:"numeric",month:"2-digit",day:"2-digit",
}).format(new Date());
const cls="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-sm text-[var(--text-primary)]";
const panel="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-5 space-y-4";
const primary="rounded-xl bg-[var(--text-primary)] px-4 py-2.5 text-sm font-medium text-[var(--surface)] disabled:opacity-50";
const secondary="rounded-xl border border-[var(--border-subtle)] px-4 py-2.5 text-sm font-medium disabled:opacity-50";
const label="block space-y-1 text-xs font-medium text-[var(--text-secondary)]";
const methods:PayMethod[]=["M-Pesa Paybill","M-Pesa Till","Bank EFT / RTGS",
 "Corporate Cheque","Cash","Other"];
const header=(title:string,description:string)=><div className="space-y-1">
 <h2 className="text-lg font-semibold">{title}</h2>
 <p className="text-sm text-[var(--text-secondary)]">{description}</p>
</div>;
const badge=(status:string)=><span className="rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-xs">{status}</span>;
const empty=(text:string)=><p className="rounded-xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">{text}</p>;
function Select({value,onChange,options,placeholder}:{
 value:string;onChange:(value:string)=>void;
 options:Array<{value:string;label:string}>;placeholder:string
}){
 return <select value={value} onChange={e=>onChange(e.target.value)} className={cls}>
  <option value="">{placeholder}</option>
  {options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
 </select>;
}
function Metric({name,value,detail}:{name:string;value:string;detail?:string}){
 return <div className={panel}>
  <div className="text-xs text-[var(--text-secondary)]">{name}</div>
  <div className="text-xl font-semibold">{value}</div>
  {detail&&<div className="text-xs text-[var(--text-secondary)]">{detail}</div>}
 </div>;
}
export function Phase3EWorkbench({section}:{section:Section}){
 const params=useSearchParams();
 const [data,setData]=useState<FinanceSnapshot|null>(null);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false);
 const [refresh,setRefresh]=useState(0);
 const [notice,setNotice]=useState<{error:boolean;text:string}|null>(null);
 const pending=useRef<{signature:string;key:string}|null>(null);
 const [selectedInvoiceId,setSelectedInvoiceId]=useState("");
 const [selectedPaymentId,setSelectedPaymentId]=useState("");
 const [counterpartyId,setCounterpartyId]=useState("");
 const [direction,setDirection]=useState<"Customer Receipt"|"Supplier Disbursement">("Customer Receipt");
 const [paymentMethod,setPaymentMethod]=useState<PayMethod>("M-Pesa Paybill");
 const [paymentRef,setPaymentRef]=useState("");
 const [paymentDate,setPaymentDate]=useState(dateToday());
 const [paymentAmount,setPaymentAmount]=useState("");
 const [documentId,setDocumentId]=useState("");
 const [allocationAmount,setAllocationAmount]=useState("");
 const [allocateDocumentId,setAllocateDocumentId]=useState("");
 const [allocateAmount,setAllocateAmount]=useState("");
 const [bankReference,setBankReference]=useState("");
 const [reconcileNotes,setReconcileNotes]=useState("");
 const [stmtCustomerId,setStmtCustomerId]=useState("");
 const [stmtFrom,setStmtFrom]=useState(()=>{
  const d=new Date();d.setDate(d.getDate()-30);
  return new Intl.DateTimeFormat("sv-SE",{timeZone:"Africa/Nairobi",
   year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
 });
 const [stmtTo,setStmtTo]=useState(dateToday());
 const [statement,setStatement]=useState<FinanceStatement|null>(null);
 const [stmtLoading,setStmtLoading]=useState(false);
 const [search,setSearch]=useState("");
 const [showOpenOnly,setShowOpenOnly]=useState(false);

 const load=useCallback(async(signal?:AbortSignal)=>{
  const response=await fetch(endpoint,{cache:"no-store",credentials:"same-origin",signal});
  const result=await response.json() as FinanceSnapshot & {error?:string};
  if(!response.ok||!result.ok)throw new Error(result.error??"Unable to load persisted finances.");
  setData(result);
  return result;
 },[]);
 useEffect(()=>{
  const abort=new AbortController();
  setLoading(true);
  void load(abort.signal).then(result=>{
   const linkedInvoice=params.get("invoice");
   if(linkedInvoice){
    const match=result.invoices.find(x=>x.invoiceNumber===linkedInvoice);
    if(match)setSelectedInvoiceId(match.id);
   }
  }).catch(err=>{
   if(!abort.signal.aborted){
    setData(null);
    setNotice({error:true,text:err instanceof Error?err.message:"Finance data unavailable."});
   }
  }).finally(()=>{if(!abort.signal.aborted)setLoading(false)});
  return()=>abort.abort();
 },[load,refresh,params]);

 async function mutate(payload:FinanceActionInput){
  if(busy)return false;
  const signature=JSON.stringify(payload);
  const key=pending.current?.signature===signature?pending.current.key:crypto.randomUUID();
  pending.current={signature,key};
  setBusy(true);setNotice(null);
  try{
   const response=await fetch(endpoint,{method:"POST",
    credentials:"same-origin",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...payload,idempotencyKey:key}),
   });
   const result=await response.json() as {
    ok:boolean;result?:Record<string,unknown>;error?:string;retryable?:boolean;
   };
   if(!response.ok||!result.ok){
    if(result.retryable===false)pending.current=null;
    throw new Error(result.error??"Financial transaction not confirmed.");
   }
   pending.current=null;
   const posted=result.result??{};
   if(typeof posted.invoiceId==="string")setSelectedInvoiceId(posted.invoiceId);
   if(typeof posted.paymentId==="string")setSelectedPaymentId(posted.paymentId);
   setNotice({error:false,text:"Posted successfully. "+JSON.stringify(posted)});
   setRefresh(x=>x+1);
   return true;
  }catch(err){
   setNotice({error:true,text:
    (err instanceof Error?err.message:"Unable to confirm financial transaction.")+
    "\nIf the outcome is uncertain, repeat unchanged values with the retained idempotency key.",
   });
   return false;
  }finally{setBusy(false)}
 }
 const invoices=data?.invoices??[];
 const payables=data?.supplierPayables??[];
 const payments=data?.payments??[];
 const openInvoices=invoices.filter(x=>x.balanceKes>0);
 const openPayables=payables.filter(x=>x.balanceKes>0);
 const selectedInvoice=invoices.find(x=>x.id===selectedInvoiceId);
 const selectedPayment=payments.find(p=>p.id===selectedPaymentId);
 const hasAllocationPermission=Boolean(data?.capabilities.canAllocatePayment);
 const canReceive=Boolean(data?.capabilities.canRecordPayment&&hasAllocationPermission);
 const targetIsSupplier=direction==="Supplier Disbursement";
 const counterparties=targetIsSupplier?data?.suppliers??[]:data?.customers??[];
 const eligibleDocuments=targetIsSupplier?
  openPayables.filter(x=>x.supplierId===counterpartyId).map(x=>({
   id:x.id,label:x.payableNumber+" · "+money(x.balanceKes),balance:x.balanceKes,
  })):
  openInvoices.filter(x=>x.customerId===counterpartyId).map(x=>({
   id:x.id,label:x.invoiceNumber+" · "+money(x.balanceKes),balance:x.balanceKes,
  }));
 const allocationTargetBalance=eligibleDocuments.find(x=>x.id===documentId)?.balance??0;
 const paymentTargets=selectedPayment?.direction==="Supplier Disbursement"?
  openPayables.filter(x=>x.supplierId===selectedPayment.supplierId).map(x=>({
   id:x.id,label:x.payableNumber+" · "+money(x.balanceKes),balance:x.balanceKes,
  })):
  openInvoices.filter(x=>x.customerId===selectedPayment?.customerId).map(x=>({
   id:x.id,label:x.invoiceNumber+" · "+money(x.balanceKes),balance:x.balanceKes,
  }));
 const selectedAllocationTarget=paymentTargets.find(x=>x.id===allocateDocumentId);

 async function recordPayment(e:FormEvent){
  e.preventDefault();
  const amount=Number(paymentAmount);
  const allocation=Number(allocationAmount);
  if(!counterpartyId||!paymentRef.trim()||amount<=0)return;
  if(documentId&&(!allocation||allocation>allocationTargetBalance||allocation>amount)){
   setNotice({error:true,text:"Enter an allocation no greater than the open document balance and cash received."});
   return;
  }
  const common={
   reference:paymentRef.trim(),method:paymentMethod,paymentDate,amountKes:amount,
  };
  const ok=targetIsSupplier?
   await mutate({action:"record_supplier_disbursement",supplierId:counterpartyId,
    ...common,...(documentId?{allocations:[{payableId:documentId,amountKes:allocation}]}:{})}):
   await mutate({action:"record_customer_receipt",customerId:counterpartyId,
    ...common,...(documentId?{allocations:[{invoiceId:documentId,amountKes:allocation}]}:{})});
  if(ok){setPaymentAmount("");setPaymentRef("");setAllocationAmount("");setDocumentId("");}
 }
 async function allocatePayment(e:FormEvent){
  e.preventDefault();
  if(!selectedPayment||!allocateDocumentId||Number(allocateAmount)<=0)return;
  const allocations=selectedPayment.direction==="Supplier Disbursement"?
   [{payableId:allocateDocumentId,amountKes:Number(allocateAmount)}]:
   [{invoiceId:allocateDocumentId,amountKes:Number(allocateAmount)}];
  const ok=await mutate({action:"allocate_payment",paymentId:selectedPayment.id,allocations});
  if(ok){setAllocateDocumentId("");setAllocateAmount("");}
 }
 async function reconcilePayment(e:FormEvent){
  e.preventDefault();
  if(!selectedPayment||!bankReference.trim())return;
  const ok=await mutate({action:"reconcile_payment",paymentId:selectedPayment.id,
   bankStatementRef:bankReference.trim(),notes:reconcileNotes.trim()});
  if(ok){setBankReference("");setReconcileNotes("");}
 }
 async function loadStatement(e?:FormEvent){
  e?.preventDefault();
  if(!stmtCustomerId)return;
  setStmtLoading(true);setNotice(null);
  try{
   const q=new URLSearchParams({customerId:stmtCustomerId,from:stmtFrom,to:stmtTo});
   const response=await fetch(endpoint+"/statement?"+q.toString(),{
    cache:"no-store",credentials:"same-origin",
   });
   const result=await response.json() as FinanceStatement & {error?:string};
   if(!response.ok||!result.ok)throw new Error(result.error??"Customer statement failed.");
   setStatement(result);
  }catch(err){
   setStatement(null);
   setNotice({error:true,text:err instanceof Error?err.message:"Statement unavailable."});
  }finally{setStmtLoading(false)}
 }
 function exportStatement(){
  if(!statement)return;
  const safe=(v:unknown)=>{
   const raw=String(v??"");
   // Neutralize spreadsheet formula injection in downloaded customer/reference text.
   const value=typeof v==="string"&&/^[=+\-@\t\r]/.test(raw)?"'"+raw:raw;
   return '"'+value.replaceAll('"','""')+'"';
  };
  const lines=[
   ["Customer",statement.customerName],
   ["From",statement.fromDate],["To",statement.toDate],
   ["Opening balance KES",statement.openingBalanceKes],[],
   ["Date","Type","Reference","Debit KES","Credit KES","Balance KES"],
   ...statement.entries.map(e=>[
    e.date,e.type,e.reference,e.debitKes,e.creditKes,e.balanceKes,
   ]),
   [],["Closing balance KES",statement.closingBalanceKes],
  ];
  const csv=lines.map(row=>row.map(safe).join(",")).join("\r\n");
  const file=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(file);
  const a=document.createElement("a");a.href=url;
  a.download="customer-statement-"+statement.customerId+"-"+statement.toDate+".csv";
  document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
 }
 const filteredInvoices=invoices.filter(x=>
  (!showOpenOnly||x.balanceKes>0)&&
  (!search||[x.invoiceNumber,x.customerName,x.orderNumber].some(s=>
   s.toLowerCase().includes(search.toLowerCase()))));
 const totalBilled=useMemo(()=>invoices.reduce((a,x)=>a+Number(x.totalKes),0),[invoices]);

 return <div className="space-y-6">
  <header className="flex flex-wrap items-start justify-between gap-4">
   <div><h1 className="text-2xl font-semibold">
    {section==="finance"?"Financial command center":section==="invoices"?
     "Customer invoices":"Payments and allocations"}
   </h1><p className="mt-1 text-sm text-[var(--text-secondary)]">
    Persistent accounts receivable, supplier payables, cash allocations and bank reconciliation.
   </p></div>
   <button className={secondary} disabled={loading||busy}
    onClick={()=>setRefresh(x=>x+1)}>{loading?"Loading…":"Refresh ledger"}</button>
  </header>
  <nav aria-label="Finance workspaces" className="flex flex-wrap gap-2">
   <Link href="/finance" className={section==="finance"?primary:secondary}>Accounts overview</Link>
   <Link href="/invoices" className={section==="invoices"?primary:secondary}>Customer invoices</Link>
   <Link href="/payments" className={section==="payments"?primary:secondary}>Payments</Link>
   <Link href="/fulfillment" className={secondary}>Verified deliveries</Link>
   <Link href="/procurement" className={secondary}>Procurement</Link>
  </nav>
  <p className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs text-[var(--text-secondary)]">
   Invoices use verified accepted quantities only. Payments are manually recorded cash
   events until reconciled against an external statement. No M-Pesa or bank automation is implied.
  </p>
  {notice&&<div role={notice.error?"alert":"status"} className="rounded-xl border border-[var(--border-subtle)] p-4 text-sm">
   <strong>{notice.error?"Transaction needs attention":"Database transaction posted"}</strong>
   <p className="mt-1 whitespace-pre-wrap">{notice.text}</p>
  </div>}
  {loading&&<p role="status">Loading persisted finance records…</p>}
  {data&&<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
   <Metric name="Customer receivables" value={money(data.summary.totalReceivablesKes)}
    detail={"Overdue: "+money(data.summary.overdueReceivablesKes)}/>
   <Metric name="Supplier payables" value={money(data.summary.supplierPayablesKes)}
    detail={"Due in 7 days: "+money(data.summary.supplierDueWithin7DaysKes)}/>
   <Metric name="Unapplied customer receipts" value={money(data.summary.unappliedCustomerCashKes)}
    detail="Customer advances or receipts awaiting invoice allocation"/>
   <Metric name="Unreconciled bank / M-Pesa entries"
    value={n(data.summary.unreconciledCount)}
    detail={"Month cash in: "+money(data.summary.cashReceivedThisMonthKes)}/>
  </div>}

  {data&&section==="invoices"&&<>
   <div className="grid gap-3 sm:grid-cols-3">
    <Metric name="Recently issued invoice value" value={money(totalBilled)}
     detail="Latest 100 invoices in the listing"/>
    <Metric name="Total outstanding receivables" value={money(data.summary.totalReceivablesKes)}/>
    <Metric name="Verified handoffs awaiting issuance" value={n(data.readyHandoffs.length)}
     detail="Latest 100 ready handoffs"/>
   </div>
   <section className={panel}>
    {header("Verified PODs ready for invoicing",
      "A verified delivery creates a billing handoff, not an invoice. Posting locks its accepted source quantities.")}
    {data.readyHandoffs.length===0?empty("No verified unbilled delivery handoffs."):
     data.readyHandoffs.map(h=><div key={h.handoffId}
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
      <div><strong>{h.customerName}</strong>
       <p className="text-xs text-[var(--text-secondary)]">{h.orderNumber} · POD {h.podId.slice(0,8)}</p>
      </div>
      <strong>{money(h.amountKes)}</strong>
      {data.capabilities.canIssueInvoice&&<button className={primary} disabled={busy}
       onClick={()=>void mutate({action:"issue_invoice",handoffId:h.handoffId})}>
       Issue invoice from accepted quantity
      </button>}
     </div>)}
   </section>
   <section className={panel}>
    {header("Issued customer invoices","Invoice totals remain immutable; only cash allocations change outstanding balances.")}
    <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
     <input className={cls} placeholder="Search invoice, customer or order"
      value={search} onChange={e=>setSearch(e.target.value)}/>
     <label className="flex items-center gap-2 text-sm"><input type="checkbox"
      checked={showOpenOnly} onChange={e=>setShowOpenOnly(e.target.checked)}/>Open only</label>
    </div>
    {filteredInvoices.length===0?empty("No invoices match this filter."):
     <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr className="border-b border-[var(--border-subtle)]">
       <th className="p-2">Invoice / customer</th><th>Total</th><th>Paid</th><th>Open</th><th>Due</th><th>Status</th>
      </tr></thead><tbody>{filteredInvoices.map(i=><tr key={i.id}
       className="border-b border-[var(--border-subtle)]">
       <td className="p-2"><button className="font-semibold underline" onClick={()=>setSelectedInvoiceId(i.id)}>
        {i.invoiceNumber}</button><p className="text-xs">{i.customerName} · {i.orderNumber}</p></td>
       <td>{money(i.totalKes)}</td><td>{money(i.paidKes)}</td><td>{money(i.balanceKes)}</td>
       <td>{i.dueDate}</td><td>{badge(i.status)}</td>
      </tr>)}</tbody>
     </table></div>}
    {selectedInvoice&&<InvoiceDetail invoice={selectedInvoice}
     lines={data.invoiceLines.filter(l=>l.invoiceId===selectedInvoice.id)}
     canRecord={canReceive}/>}
    <p className="text-xs text-[var(--text-secondary)]">
     Displaying the latest 100 invoices. Overview balances include all persisted invoices.
    </p>
   </section>
  </>}

  {data&&section==="finance"&&<>
   <div className="grid gap-4 xl:grid-cols-2">
    <section className={panel}>
     {header("Open customer receivables","Outstanding and overdue amounts from posted invoices.")}
     {openInvoices.length===0?empty("No customer invoices outstanding."):
      openInvoices.map(i=><div key={i.id}
       className="flex flex-wrap justify-between gap-2 border-b border-[var(--border-subtle)] py-2 text-sm">
       <div><strong>{i.customerName}</strong><p className="text-xs">{i.invoiceNumber} · Due {i.dueDate}</p></div>
       <div className="text-right"><strong>{money(i.balanceKes)}</strong>
        <p>{badge(i.dueDate<dateToday()?"Overdue":i.status)}</p>
       </div>
      </div>)}
    </section>
    <section className={panel}>
     {header("Open supplier obligations","Persistent supplier invoices and payables from verified goods receipts.")}
     {openPayables.length===0?empty("No supplier payable balances remain."):
      openPayables.map(p=><div key={p.id}
       className="flex flex-wrap justify-between gap-2 border-b border-[var(--border-subtle)] py-2 text-sm">
       <div><strong>{p.supplierName}</strong>
        <p className="text-xs">{p.payableNumber} · Supplier invoice {p.invoiceRef} · Due {p.dueDate}</p></div>
       <div className="text-right"><strong>{money(p.balanceKes)}</strong>
        <p>{badge(p.dueDate<dateToday()?"Overdue":p.status)}</p>
       </div>
      </div>)}
    </section>
   </div>
   <section className={panel}>
    {header("Customer account statements","Customer charges and actual recorded receipts, including unapplied advances.")}
    <form className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_auto] md:items-end"
     onSubmit={e=>void loadStatement(e)}>
     <label className={label}>Customer
      <Select value={stmtCustomerId} onChange={v=>{setStmtCustomerId(v);setStatement(null)}}
       placeholder="Select customer"
       options={data.customers.map(c=>({value:c.id,label:c.name}))}/>
     </label>
     <label className={label}>From<input className={cls} type="date" value={stmtFrom}
       onChange={e=>setStmtFrom(e.target.value)}/></label>
     <label className={label}>To<input className={cls} type="date" max={dateToday()}
       value={stmtTo} onChange={e=>setStmtTo(e.target.value)}/></label>
     <button className={primary} disabled={stmtLoading||!stmtCustomerId}>
      {stmtLoading?"Generating…":"Generate statement"}
     </button>
    </form>
    {statement&&<div className="space-y-3">
     <div className="flex flex-wrap justify-between gap-3">
      <div><strong>{statement.customerName}</strong>
       <p className="text-xs">{statement.fromDate} to {statement.toDate}</p>
      </div>
      <button className={secondary} onClick={exportStatement}>Download CSV statement</button>
     </div>
     <div className="grid gap-2 sm:grid-cols-3">
      <Metric name="Opening balance" value={money(statement.openingBalanceKes)}/>
      <Metric name="Customer cash received" value={money(statement.cashReceivedKes)}/>
      <Metric name="Closing net balance" value={money(statement.closingBalanceKes)}/>
     </div>
     {statement.entries.length===0?empty("No invoices or receipts in this period."):
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
       <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Charges</th>
        <th>Receipts</th><th>Running balance</th></tr></thead>
       <tbody>{statement.entries.map(x=><tr key={x.id}
        className="border-t border-[var(--border-subtle)]">
        <td className="py-2">{x.date}</td><td>{x.type}</td><td>{x.reference}</td>
        <td>{money(x.debitKes)}</td><td>{money(x.creditKes)}</td><td>{money(x.balanceKes)}</td>
       </tr>)}</tbody>
      </table></div>}
    </div>}
   </section>
  </>}
  {data&&section==="payments"&&<>
   <section className={panel}>
    {header("Record customer receipts and supplier disbursements",
     "External reference identifies each cash event. Allocations are atomic, and advances remain unapplied until assigned.")}
    {!canReceive?empty("This account cannot record and allocate payments. Read-only transaction history remains available."):
     <form className="space-y-3" onSubmit={e=>void recordPayment(e)}>
      <div className="grid gap-3 md:grid-cols-2">
       <label className={label}>Direction
        <select className={cls} value={direction} onChange={e=>{
         setDirection(e.target.value as typeof direction);
         setCounterpartyId("");setDocumentId("");setAllocationAmount("");
        }}>
         <option value="Customer Receipt">Customer receipt (AR)</option>
         <option value="Supplier Disbursement">Supplier payment (AP)</option>
        </select>
       </label>
       <label className={label}>{targetIsSupplier?"Supplier":"Customer"}
        <Select value={counterpartyId} onChange={v=>{
         setCounterpartyId(v);setDocumentId("");setAllocationAmount("");
        }} placeholder={targetIsSupplier?"Select supplier":"Select customer"}
         options={counterparties.map(c=>({value:c.id,label:c.name}))}/>
       </label>
       <label className={label}>Payment method
        <select className={cls} value={paymentMethod}
         onChange={e=>setPaymentMethod(e.target.value as PayMethod)}>
         {methods.map(m=><option key={m} value={m}>{m}</option>)}
        </select>
       </label>
       <label className={label}>Payment date
        <input required className={cls} type="date" max={dateToday()}
         value={paymentDate} onChange={e=>setPaymentDate(e.target.value)}/>
       </label>
       <label className={label}>External transaction reference
        <input required minLength={2} className={cls} value={paymentRef}
         onChange={e=>setPaymentRef(e.target.value)}
         placeholder="M-Pesa or bank reference"/>
       </label>
       <label className={label}>Cash amount (KES)
        <input required type="number" step=".01" min=".01" className={cls}
         value={paymentAmount} onChange={e=>setPaymentAmount(e.target.value)}/>
       </label>
      </div>
      <div className="rounded-xl border border-[var(--border-subtle)] p-3 space-y-3">
       <p className="text-sm font-semibold">Optional immediate document allocation</p>
       <p className="text-xs text-[var(--text-secondary)]">
        Record the full cash amount even when allocating only part. Unapplied cash is preserved for later allocation.
       </p>
       <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>Open invoice or supplier payable
         <Select value={documentId} onChange={v=>{
          setDocumentId(v);setAllocationAmount("");
         }} placeholder="Leave unallocated"
          options={eligibleDocuments.map(x=>({value:x.id,label:x.label}))}/>
        </label>
        {documentId&&<label className={label}>
         Allocate now, max {money(Math.min(allocationTargetBalance,Number(paymentAmount)||0))}
         <input required type="number" className={cls} min=".01" step=".01"
          max={Math.min(allocationTargetBalance,Number(paymentAmount)||0)}
          value={allocationAmount} onChange={e=>setAllocationAmount(e.target.value)}/>
        </label>}
       </div>
      </div>
      <button className={primary} type="submit"
       disabled={busy||!counterpartyId||!paymentRef.trim()||Number(paymentAmount)<=0}>
       {targetIsSupplier?"Post supplier disbursement":"Post customer receipt"}
      </button>
     </form>}
   </section>
   <div className="grid gap-4 xl:grid-cols-2">
    <section className={panel}>
     {header("Allocate unapplied cash","Move existing recorded cash to open invoices or supplier payables. Never create cash again.")}
     {!hasAllocationPermission?empty("Allocation permission is required."):
      <form className="space-y-3" onSubmit={e=>void allocatePayment(e)}>
       <label className={label}>Payment with unapplied balance
        <Select value={selectedPaymentId} onChange={v=>{
         setSelectedPaymentId(v);setAllocateDocumentId("");setAllocateAmount("");
        }} placeholder="Choose payment"
         options={payments.filter(p=>p.unappliedKes>0).map(p=>({
          value:p.id,label:p.reference+" · "+p.counterpartyName+" · Unapplied "+money(p.unappliedKes),
         }))}/>
       </label>
       {selectedPayment&&<p className="text-xs">
        {badge(selectedPayment.direction)} · Unapplied {money(selectedPayment.unappliedKes)}
       </p>}
       <label className={label}>Open document for the same counterparty
        <Select value={allocateDocumentId} onChange={v=>{setAllocateDocumentId(v);setAllocateAmount("")}}
         placeholder="Choose open document"
         options={paymentTargets.map(p=>({value:p.id,label:p.label}))}/>
       </label>
       {allocateDocumentId&&<label className={label}>
        Additional allocation (KES)
        <input className={cls} type="number" step=".01" min=".01"
         max={Math.min(selectedPayment?.unappliedKes??0,selectedAllocationTarget?.balance??0)}
         value={allocateAmount} onChange={e=>setAllocateAmount(e.target.value)}/>
       </label>}
       <button className={primary} type="submit"
        disabled={busy||!selectedPayment||!allocateDocumentId||Number(allocateAmount)<=0}>
        Allocate existing payment
       </button>
      </form>}
    </section>
    <section className={panel}>
     {header("Reconcile against bank or M-Pesa evidence",
      "Confirm recorded transactions against an external statement reference; this does not change allocated invoice balances.")}
     {!data.capabilities.canReconcile?empty("Finance reconciliation permission is required."):
      <form className="space-y-3" onSubmit={e=>void reconcilePayment(e)}>
       <label className={label}>Unreconciled payment
        <Select value={selectedPaymentId} onChange={v=>setSelectedPaymentId(v)}
         placeholder="Select posted payment"
         options={payments.filter(p=>p.status==="Posted").map(p=>({
          value:p.id,label:p.reference+" · "+p.counterpartyName+" · "+money(p.amountKes),
         }))}/>
       </label>
       <label className={label}>Bank statement entry reference
        <input className={cls} required minLength={2} value={bankReference}
         onChange={e=>setBankReference(e.target.value)}/>
       </label>
       <label className={label}>Reconciliation notes
        <textarea className={cls} rows={2} value={reconcileNotes}
         onChange={e=>setReconcileNotes(e.target.value)}
         placeholder="Evidence source and matching details"/>
       </label>
       <button className={primary} type="submit"
        disabled={busy||!selectedPayment||selectedPayment.status!=="Posted"||!bankReference.trim()}>
        Reconcile cash event
       </button>
      </form>}
    </section>
   </div>
   <section className={panel}>
    {header("Recorded cash ledger","A Posted entry is recorded but not yet externally reconciled.")}
    {payments.length===0?empty("No customer or supplier cash events have been recorded."):
     <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr className="border-b border-[var(--border-subtle)]">
       <th>Reference</th><th>Date / method</th><th>Counterparty</th><th>Cash</th>
       <th>Applied</th><th>Unapplied</th><th>Status</th>
      </tr></thead><tbody>{payments.map(p=><tr key={p.id}
       className="border-b border-[var(--border-subtle)]">
       <td className="py-2"><button className="font-semibold underline"
        onClick={()=>setSelectedPaymentId(p.id)}>{p.reference}</button>
        <p className="text-xs">{p.direction}</p>
       </td>
       <td>{p.paymentDate}<p className="text-xs">{p.method}</p></td>
       <td>{p.counterpartyName}</td>
       <td>{money(p.amountKes)}</td><td>{money(p.allocatedKes)}</td>
       <td>{money(p.unappliedKes)}</td><td>{badge(p.status)}</td>
      </tr>)}</tbody>
     </table></div>}
    {selectedPayment&&<div className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm">
     <strong>Selected payment: {selectedPayment.reference}</strong>
     <p>{selectedPayment.direction} · {selectedPayment.counterpartyName}</p>
     {selectedPayment.bankStatementRef&&<p>Statement reference: {selectedPayment.bankStatementRef}</p>}
     <p className="text-xs font-semibold">Document allocations</p>
     {data.allocations.filter(a=>a.paymentId===selectedPayment.id).map(a=>
      <p key={a.id}>{a.invoiceId?
       invoices.find(i=>i.id===a.invoiceId)?.invoiceNumber??a.invoiceId:
       payables.find(p=>p.id===a.payableId)?.payableNumber??a.payableId}
       {" · "+money(a.amountKes)}</p>)}
    </div>}
    <p className="text-xs text-[var(--text-secondary)]">
     Latest 150 payments shown. Financial summary amounts include all persisted entries.
    </p>
   </section>
  </>}
  {data&&!data.capabilities.canRecordPayment&&!data.capabilities.canIssueInvoice&&
   <p className="text-xs text-[var(--text-secondary)]">
    This account has read-only finance access. Authorization is enforced on the API and in PostgreSQL.
   </p>}
 </div>;
}

function InvoiceDetail({invoice,lines,canRecord}:{
 invoice:FinanceInvoice;lines:FinanceSnapshot["invoiceLines"];canRecord:boolean;
}){
 return <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-4 text-sm">
  <div className="flex flex-wrap justify-between gap-2">
   <div><h3 className="font-semibold">{invoice.invoiceNumber}</h3>
    <p>{invoice.customerName} · Order {invoice.orderNumber}</p>
    <p>Verified POD: {invoice.podId}</p>
   </div>
   <div>{badge(invoice.status)} <p>Issued: {invoice.issueDate}</p>
    <p>Due: {invoice.dueDate}</p><p>{invoice.paymentTerms}</p>
   </div>
  </div>
  <div className="overflow-x-auto"><table className="w-full text-left">
   <thead><tr className="border-b border-[var(--border-subtle)]">
    <th>Accepted product</th><th>Qty</th><th>Unit price</th><th>Line total</th>
   </tr></thead><tbody>{lines.map(l=><tr className="border-b border-[var(--border-subtle)]" key={l.id}>
    <td className="py-2">{l.productName}<p className="text-xs">{l.sku}</p></td>
    <td>{n(l.quantity)} {l.unit}</td><td>{money(l.unitPriceKes)}</td><td>{money(l.totalKes)}</td>
   </tr>)}</tbody></table>
  </div>
  <div className="space-y-1">
   <p>Issued total: <strong>{money(invoice.totalKes)}</strong></p>
   <p>Customer payments: <strong>{money(invoice.paidKes)}</strong></p>
   <p>Balance due: <strong>{money(invoice.balanceKes)}</strong></p>
  </div>
  {canRecord&&invoice.balanceKes>0&&<Link href={"/payments?invoice="+encodeURIComponent(invoice.invoiceNumber)}
   className={secondary}>Record payment toward this invoice</Link>}
  <p className="text-xs text-[var(--text-secondary)]">
   This read-only preview is not a tax invoice, fiscal receipt or eTIMS submission.
   Tax compliance and document rendering require separate integration.
  </p>
 </section>;
}
