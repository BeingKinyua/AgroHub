"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {FileText} from "lucide-react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {Card,StatusBadge} from "@/components/ui/primitives";
import {type CustomerAgreement,type CustomerRecord,dateText} from "./customer-model";
const supabase=createSupabaseBrowserClient();

export function ApprovedTenderDocuments({canView}:{canView:boolean}){
 const [agreements,setAgreements]=useState<CustomerAgreement[]>([]);
 const [names,setNames]=useState<Record<string,string>>({});
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(true);
 useEffect(()=>{
  if(!canView){setLoading(false);return;}
  let active=true;
  const load=async()=>{
   const [a,c]=await Promise.all([
    supabase.from("customer_agreements").select("*").in("status",["Active","Superseded"]).order("approved_at",{ascending:false}).limit(150),
    supabase.from("customers").select("id,name"),
   ]);
   if(!active)return;
   setAgreements((a.data??[]) as CustomerAgreement[]);
   setNames(Object.fromEntries(((c.data??[]) as Pick<CustomerRecord,"id"|"name">[]).map(row=>[row.id,row.name])));
   setError(a.error?.message??"");setLoading(false);
  };
  void load();return()=>{active=false};
 },[canView]);
 const open=async(path:string|null)=>{
  if(!path){setError("No file is associated with this tender.");return;}
  const {data,error:err}=await supabase.storage.from("customer-tenders").createSignedUrl(path,120);
  if(err||!data?.signedUrl){setError(err?.message??"Unable to open tender PDF.");return;}
  window.open(data.signedUrl,"_blank","noopener,noreferrer");
 };
 if(!canView)return null;
 return <Card padding="p-4 sm:p-5" className="mb-6">
  <h2 className="ui-section-title mb-2">Institutional tender documents</h2>
  <p className="ui-meta mb-4">Approved and superseded signed agreements are stored privately. Each document is linked to its institutional customer.</p>
  {loading&&<p role="status" className="ui-meta">Loading approved tender documents…</p>}
  {error&&<p role="alert" className="ui-meta">{error}</p>}
  {!loading&&agreements.length===0&&<p className="ui-meta">No approved tender documents.</p>}
  {agreements.length>0&&<div className="overflow-x-auto border border-[var(--border-subtle)]"><table className="ui-table min-w-full text-left">
   <thead><tr>{["Tender document","Customer","Version","Valid until","Status","Actions"].map(h=><th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
   <tbody className="divide-y divide-[var(--border-subtle)]">{agreements.map(a=><tr key={a.id}>
    <td className="px-4 py-3 text-sm font-medium">{a.document_name??a.tender_reference}</td>
    <td className="px-4 py-3"><Link className="text-sm underline" href={"/customers?customerId="+encodeURIComponent(a.customer_id)}>{names[a.customer_id]??a.customer_id}</Link></td>
    <td className="px-4 py-3 text-sm">{a.version}</td>
    <td className="px-4 py-3 text-sm">{dateText(a.effective_to)}</td>
    <td className="px-4 py-3"><StatusBadge status={a.status}/></td>
    <td className="px-4 py-3"><button className="ui-button ui-button-secondary" type="button" onClick={()=>void open(a.document_path)}><FileText size={14}/> View PDF</button></td>
   </tr>)}</tbody>
  </table></div>}
 </Card>;
}
