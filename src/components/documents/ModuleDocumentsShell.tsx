"use client";
import {useEffect,useState,type ReactNode} from "react";
import {ContextDocumentsPanel} from "./ContextDocumentsPanel";
import {type DocumentModule} from "./document-contract";
import {useBos} from "@/lib/services/bos-context";
export function ModuleDocumentsShell({module,children,entityId,entityType}:{
 module:DocumentModule;children:ReactNode;entityId?:string;entityType?:string;
}){
 const {can}=useBos();
 const [tab,setTab]=useState<"workflow"|"documents">("workflow");
 useEffect(()=>{
  if(new URLSearchParams(window.location.search).get("tab")==="documents")setTab("documents");
 },[]);
 const viewPermission=({customers:"customers.view",suppliers:"suppliers.view",procurement:"procurement.view",
  inventory:"inventory.view",fulfillment:"fulfillment.view",deliveries:"deliveries.view",
  finance:"finance.view",orders:"orders.view"} as const)[module];
 if(!can(viewPermission))return <>{children}</>;
 return <div className="space-y-5">
  <nav aria-label="Module sections" className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2">
   <button type="button" className="ui-tab" aria-pressed={tab==="workflow"} onClick={()=>setTab("workflow")}>
    {module==="customers"?"Customer workspace":module==="suppliers"?"Supplier workspace":"Workflow"}
   </button>
   <button type="button" className="ui-tab" aria-pressed={tab==="documents"} onClick={()=>setTab("documents")}>Documents</button>
  </nav>
  {tab==="workflow"?children:<ContextDocumentsPanel module={module} entityId={entityId} entityType={entityType}/>}
 </div>;
}
