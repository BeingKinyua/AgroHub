"use client";
import Link from "next/link";
import {PageHeader,Card} from "@/components/ui/primitives";
import {useBos} from "@/lib/services/bos-context";
import {documentModules,type DocumentModule} from "@/components/documents/document-contract";

export default function DocumentsMovedPage(){
 const {can}=useBos();
 const modules=Object.entries(documentModules) as [DocumentModule,(typeof documentModules)[DocumentModule]][];
 return <div className="space-y-5">
  <PageHeader title="Documents now live in their workflows"
   description="The former standalone document registry has been retired. Attachments, tender agreements and evidence are managed beside their originating business records."/>
  <p className="ui-meta">Existing approved customer tenders remain available in Customers. Business-issued invoices, GRNs and PODs retain their original approval and audit workflows.</p>
  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
   {modules.filter(([,settings])=>can(settings.view)).map(([module,settings])=>
    <Link key={module} href={"/"+module+"?tab=documents"} className="block hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]">
     <Card padding="p-5">
      <h2 className="ui-section-title">{settings.label}</h2>
      <p className="ui-meta mt-2">Open document table and linked workflow records</p>
     </Card>
    </Link>
   )}
  </div>
  <p className="ui-meta">The previous demo metadata-only entries were not uploaded files and have not been fabricated into persistent documents. No historical storage buckets or legitimate business records were deleted.</p>
 </div>;
}
