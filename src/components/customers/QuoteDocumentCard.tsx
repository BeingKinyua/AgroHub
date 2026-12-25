"use client";
import {useEffect,useState} from "react";
import {Download,FileText,Send} from "lucide-react";

type Props={
 quoteId:string;quoteNumber:string;version?:number;ready:boolean;
 canSend?:boolean;busy?:boolean;
 onOpen:()=>void;onSend?:()=>void;onDownload?:()=>void;
};
export function QuoteDocumentCard({quoteId,quoteNumber,version=1,ready,canSend=false,busy=false,onOpen,onSend,onDownload}:Props){
 const [preview,setPreview]=useState<string|null>(null);
 useEffect(()=>{
  if(!ready){setPreview(null);return;}
  let active=true;
  const controller=new AbortController();
  void fetch("/api/bos/quotes/"+quoteId+"/pdf",{credentials:"same-origin",signal:controller.signal})
   .then(r=>r.ok?r.json():null).then(data=>{if(active)setPreview(data?.url??null)}).catch(()=>{});
  return()=>{active=false;controller.abort();};
 },[quoteId,ready]);
 return <article className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
  <button type="button" className="block w-full text-left" onClick={onOpen} disabled={busy}
   aria-label={"Open quotation "+quoteNumber}>
   <div className="flex h-44 items-center justify-center overflow-hidden bg-[var(--bg-subtle)]">
    {preview?<iframe src={preview+"#toolbar=0&navpanes=0"} title={"Preview of "+quoteNumber}
      className="pointer-events-none h-full w-full border-0" loading="lazy"/>:
     <div className="flex flex-col items-center gap-2 text-[var(--text-secondary)]">
      <FileText size={38} strokeWidth={1.5}/>
      <span className="ui-meta">{ready?"PDF quotation":"Preview available after approval"}</span>
     </div>}
   </div>
   <div className="flex items-center gap-3 p-4"><FileText size={21}/><div className="min-w-0">
    <p className="truncate text-sm font-semibold">{quoteNumber}.pdf</p>
    <p className="ui-meta">Quotation · PDF · Version {version}</p>
   </div></div>
  </button>
  <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] p-3">
   {(ready||canSend)&&<button type="button" className="ui-button ui-button-secondary ui-button-compact"
     disabled={busy} onClick={onDownload??onOpen}><Download size={15}/> Download</button>}
   {canSend&&onSend&&<button type="button" className="ui-button ui-button-primary ui-button-compact"
     disabled={busy} onClick={onSend}><Send size={15}/> Send</button>}
  </div>
 </article>;
}
