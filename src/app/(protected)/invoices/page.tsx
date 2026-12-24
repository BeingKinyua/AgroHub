import {Suspense} from "react";
import {Phase3EWorkbench} from "@/components/finance/Phase3EWorkbench";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";

export default function Page(){
 return <Suspense fallback={<p role="status" className="p-6 text-sm">Loading financial workspace…</p>}>
  <ModuleDocumentsShell module="finance"><Phase3EWorkbench section="invoices"/></ModuleDocumentsShell>
 </Suspense>;
}
