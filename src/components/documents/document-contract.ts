export const documentModules = {
  customers:{label:"Customer documents",view:"customers.view",manage:"customers.edit",kinds:[{type:"customer",table:"customers",display:"name"}],categories:["Customer Contract","Tender Supporting Evidence","Correspondence","Other"]},
  suppliers:{label:"Supplier documents",view:"suppliers.view",manage:"suppliers.edit",kinds:[{type:"supplier",table:"suppliers",display:"name"}],categories:["Supplier Agreement","Supplier Quotation","Quality Certificate","Compliance Certificate","Other"]},
  procurement:{label:"Procurement documents",view:"procurement.view",manage:"procurement.create",kinds:[{type:"purchase_order",table:"purchase_orders",display:"po_number"}],categories:["Purchase Order Attachment","Supplier Quote","Sourcing Evidence","Other"]},
  inventory:{label:"Inventory documents",view:"inventory.view",manage:"inventory.receive",kinds:[{type:"goods_receipt",table:"goods_receipts",display:"receipt_number"},{type:"stock_batch",table:"stock_batches",display:"batch_number"}],categories:["Goods Received Note Evidence","Quality Certificate","Batch Evidence","Other"]},
  fulfillment:{label:"Fulfillment documents",view:"fulfillment.view",manage:"fulfillment.manage",kinds:[{type:"order",table:"orders",display:"order_number"}],categories:["Picking Record","Packing Evidence","Order Attachment","Other"]},
  deliveries:{label:"Delivery documents",view:"deliveries.view",manage:"deliveries.dispatch",kinds:[{type:"delivery_run",table:"delivery_runs",display:"id"}],categories:["Delivery Note","Proof of Delivery Evidence","Discrepancy Evidence","Other"]},
  finance:{label:"Finance documents",view:"finance.view",manage:"finance.reconcile",kinds:[{type:"customer_invoice",table:"finance_customer_invoices",display:"invoice_number"},{type:"supplier_invoice",table:"supplier_invoices",display:"invoice_ref"}],categories:["Invoice Supporting Evidence","Supplier Invoice PDF","Payment Evidence","Reconciliation Evidence","Other"]},
  orders:{label:"Order documents",view:"orders.view",manage:"orders.edit",kinds:[{type:"order",table:"orders",display:"order_number"}],categories:["Customer Purchase Order","Order Attachment","Other"]},
} as const;
export type DocumentModule=keyof typeof documentModules;
export type WorkflowDocument={
 id:string;module:DocumentModule;entity_type:string;entity_id:string;
 title:string;category:string;notes:string;file_path:string;file_name:string;
 mime_type:string;file_size_bytes:number;status:"Draft"|"Reviewed";
 supersedes_id:string|null;created_by:string;created_at:string;updated_at:string;
 reviewed_by:string|null;reviewed_at:string|null;
};
export type DocumentRow={
 id:string;source:"attachment"|"tender"|"business"|"legacy";
 title:string;category:string;entityId:string;entityType:string;
 status:string;date:string;filePath:string|null;fileName:string|null;
 bucket:"workflow-evidence"|"customer-tenders"|null;
 notes:string;editable:boolean;attachment?:WorkflowDocument;href?:string;
};
export const allowedMimeTypes=["application/pdf","image/jpeg","image/png","image/webp"];
export const maxUploadBytes=10*1024*1024;
export const documentModuleHref:(module:DocumentModule)=>string=module=>"/"+module+"?tab=documents";
export const fmtDocumentDate=(raw:string)=>raw?new Date(raw).toLocaleDateString("en-KE",{day:"numeric",month:"short",year:"numeric",timeZone:"Africa/Nairobi"}):"—";
export function documentUploadValid(file:{type:string;size:number}|null):boolean {
 return !!file && allowedMimeTypes.includes(file.type) && file.size>0 && file.size<=maxUploadBytes;
}
export function workflowDocumentPath(module:DocumentModule,id:string,filename:string) {
 const extension=filename.toLowerCase().split(".").pop();
 const safe=extension&&["pdf","png","jpg","jpeg","webp"].includes(extension)?extension:"pdf";
 return module+"/"+id+"/"+crypto.randomUUID()+"."+safe;
}
