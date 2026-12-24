"use client";
import {useEffect,useState} from "react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
import {cycleHealth,type OperationalCustomerMetric} from "./customer-model";

export type CustomerAlert={
 id:string;customerId:string;title:string;detail:string;urgency:"critical"|"important";category:string;
};
export function useCustomerAlerts(enabled:boolean){
 const [alerts,setAlerts]=useState<CustomerAlert[]>([]);
 const [unavailable,setUnavailable]=useState(false);
 useEffect(()=>{
  if(!enabled){setAlerts([]);return;}
  let active=true;const db=createSupabaseBrowserClient();
  async function refresh(){
   const [c,a,m]=await Promise.all([
    db.from("customers").select("id,name,recurring_cadence,status").eq("status","Active"),
    db.from("customer_agreements").select("customer_id,tender_reference,effective_to,status").eq("status","Active"),
    db.rpc("get_customer_operational_snapshot",{p_days:30}),
   ]);
   if(!active)return;
   if(c.error||a.error||m.error||!m.data?.customers){setUnavailable(true);setAlerts([]);return;}
   const today=new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Nairobi"});
   const metrics=new Map(((m.data.customers??[]) as OperationalCustomerMetric[]).map(row=>[row.customerId,row]));
   const next:CustomerAlert[]=[];
   for(const customer of c.data??[]){
    const last=metrics.get(customer.id)?.lastOrderDate??null;
    const health=cycleHealth(customer.recurring_cadence,last,today);
    if(health==="Off-cycle")next.push({
      id:"cycle:"+customer.id,customerId:customer.id,title:customer.name+" · off-cycle",
      detail:"No recent qualifying order against "+(customer.recurring_cadence??"the expected")+" cadence",
      urgency:"important",category:"Customer follow-up",
    });
    for(const agreement of a.data?.filter(v=>v.customer_id===customer.id)??[]){
      const due=(Date.parse(agreement.effective_to+"T12:00:00Z")-Date.parse(today+"T12:00:00Z"))/86400000;
      if(due<=45)next.push({
       id:"renewal:"+customer.id+":"+agreement.tender_reference,customerId:customer.id,
       title:customer.name+" · tender renewal",
       detail:agreement.tender_reference+" expires "+agreement.effective_to,
       urgency:due<0?"critical":"important",category:"Contract renewal",
      });
    }
   }
   setUnavailable(false);setAlerts(next.slice(0,40));
  }
  void refresh();
  const onFocus=()=>{if(document.visibilityState==="visible")void refresh()};
  window.addEventListener("focus",onFocus);document.addEventListener("visibilitychange",onFocus);
  const poll=window.setInterval(onFocus,60000);
  return()=>{active=false;window.removeEventListener("focus",onFocus);document.removeEventListener("visibilitychange",onFocus);window.clearInterval(poll)};
 },[enabled]);
 return {customerAlerts:alerts,customerAlertsUnavailable:unavailable};
}
export const customerLink=(id:string)=>"/customers?customerId="+encodeURIComponent(id);
