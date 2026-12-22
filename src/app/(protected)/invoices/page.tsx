import {Suspense} from "react";
import {Phase3EWorkbench} from "@/components/finance/Phase3EWorkbench";

export default function Page(){
 return <Suspense fallback={<p role="status" className="p-6 text-sm">Loading financial workspace…</p>}>
  <Phase3EWorkbench section="invoices"/>
 </Suspense>;
}
