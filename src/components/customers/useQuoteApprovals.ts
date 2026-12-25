"use client";
import {useEffect,useState} from "react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";

export type QuoteApprovalItem={
 id:string;quote_number:string;customer_id:string;status:"Draft"|"Pending Approval";
 created_at:string;description:string;
};
const supabase=createSupabaseBrowserClient();
// Shared live read model for action center and notifications. No demo records.
export function useQuoteApprovals(enabled:boolean){
 const [items,setItems]=useState<QuoteApprovalItem[]>([]);
 useEffect(()=>{
  if(!enabled){setItems([]);return;}
  let active=true;
  const refresh=async()=>{
   const result=await supabase.from("customer_quotes")
    .select("id,quote_number,customer_id,status,created_at,description")
    .in("status",["Draft","Pending Approval"])
    .order("created_at",{ascending:false}).limit(75);
   if(active&&result.data&&!result.error)setItems(result.data as QuoteApprovalItem[]);
  };
  void refresh();
  window.addEventListener("agrohub:quotes-updated",refresh);
  const poll=window.setInterval(()=>void refresh(),45000);
  return()=>{active=false;window.removeEventListener("agrohub:quotes-updated",refresh);window.clearInterval(poll);};
 },[enabled]);
 return items;
}
