import { z } from "zod";

const name = z.string().trim().min(1).max(160);
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().finite().positive().max(999999999999.99)
 .refine(v => Math.abs(v*100-Math.round(v*100)) < 0.000001,
  "Money must be positive, rounded to KES cents.");
const method = z.enum(["M-Pesa Paybill","M-Pesa Till",
 "Bank EFT / RTGS","Corporate Cheque","Cash","Other"]);
const invoiceAllocation = z.object({invoiceId:uuid,amountKes:cents}).strict();
const payableAllocation = z.object({payableId:name,amountKes:cents}).strict();
const common = {idempotencyKey:name};
export const financeActionSchema=z.discriminatedUnion("action",[
 z.object({action:z.literal("issue_invoice"),...common,handoffId:uuid}).strict(),
 z.object({action:z.literal("record_customer_receipt"),...common,
  customerId:name,reference:name,method,paymentDate:date,amountKes:cents,
  allocations:z.array(invoiceAllocation).max(50).optional(),
 }).strict(),
 z.object({action:z.literal("record_supplier_disbursement"),...common,
  supplierId:name,reference:name,method,paymentDate:date,amountKes:cents,
  allocations:z.array(payableAllocation).max(50).optional(),
 }).strict(),
 z.object({action:z.literal("allocate_payment"),...common,paymentId:uuid,
  allocations:z.array(z.union([invoiceAllocation,payableAllocation])).min(1).max(50),
 }).strict(),
 z.object({action:z.literal("reconcile_payment"),...common,paymentId:uuid,
  bankStatementRef:z.string().trim().min(2).max(160),
  notes:z.string().trim().max(2000).optional(),
 }).strict(),
]);
export type FinanceAction=z.infer<typeof financeActionSchema>;
export type FinanceActionInput=FinanceAction extends infer T
 ? T extends FinanceAction ? Omit<T,"idempotencyKey"> : never : never;
export const financeMutationPermissions:Record<FinanceAction["action"],
 "finance.issue_invoice"|"finance.record_payment"|"finance.allocate_payment"|"finance.reconcile">={
 issue_invoice:"finance.issue_invoice",
 record_customer_receipt:"finance.record_payment",
 record_supplier_disbursement:"finance.record_payment",
 allocate_payment:"finance.allocate_payment",
 reconcile_payment:"finance.reconcile",
};
export const financeStatementQuerySchema=z.object({
 customerId:name,
 from:date.optional(),
 to:date.optional(),
}).strict();
export function financeRpcError(error:{code?:string;message?:string}|null){
 switch(error?.code){
  case "42501":return{status:403,retryable:false,error:"Finance operation permission denied."};
  case "P0002":return{status:404,retryable:false,error:error.message??"Financial record not found."};
  case "23505":return{status:409,retryable:false,error:error.message??"Duplicate financial transaction."};
  case "23514":return{status:409,retryable:false,error:error.message??"Financial balance or lifecycle constraint violation."};
  case "22023":case "22P02":case "22007":
   return{status:400,retryable:false,error:error.message??"Invalid transaction payload."};
  case "40001":case "40P01":case "55P03":
   return{status:409,retryable:true,error:"Concurrent change detected. Retry unchanged values with the same idempotency key."};
  default:return{status:503,retryable:true,
   error:"Unable to confirm financial transaction. Retry unchanged values with the same idempotency key."};
 }
}
export type FinanceReadyHandoff={
 handoffId:string;orderId:string;orderNumber:string;customerId:string;
 customerName:string;podId:string;amountKes:number;verifiedAt:string;
};
export type FinanceInvoice={
 id:string;invoiceNumber:string;handoffId:string;podId:string;orderId:string;
 orderNumber:string;customerId:string;customerName:string;
 issueDate:string;dueDate:string;paymentTerms:string;totalKes:number;
 paidKes:number;balanceKes:number;status:string;issuedAt:string;
};
export type FinanceInvoiceLine={
 id:string;invoiceId:string;orderLineId:string;productName:string;
 sku:string;unit:string;quantity:number;unitPriceKes:number;totalKes:number;
};
export type FinancePayable={
 id:string;payableNumber:string;supplierId:string;supplierName:string;invoiceRef:string;
 issueDate:string;dueDate:string;totalKes:number;paidKes:number;balanceKes:number;status:string;
};
export type FinancePayment={
 id:string;direction:"Customer Receipt"|"Supplier Disbursement";
 reference:string;method:string;paymentDate:string;amountKes:number;
 allocatedKes:number;unappliedKes:number;status:"Posted"|"Reconciled";
 customerId:string|null;supplierId:string|null;counterpartyName:string;
 bankStatementRef:string|null;recordedAt:string;reconciledAt:string|null;
};
export type FinanceAllocation={
 id:string;paymentId:string;invoiceId:string|null;payableId:string|null;
 amountKes:number;allocatedAt:string;
};
export type FinanceSnapshot={
 ok:true;readyHandoffs:FinanceReadyHandoff[];invoices:FinanceInvoice[];
 invoiceLines:FinanceInvoiceLine[];supplierPayables:FinancePayable[];
 payments:FinancePayment[];allocations:FinanceAllocation[];
 customers:Array<{id:string;name:string;paymentTerms:string;status:string}>;
 suppliers:Array<{id:string;name:string;status:string}>;
 summary:{totalReceivablesKes:number;overdueReceivablesKes:number;
  supplierPayablesKes:number;supplierDueWithin7DaysKes:number;
  unappliedCustomerCashKes:number;unappliedSupplierPayoutKes:number;
  unreconciledCount:number;cashReceivedThisMonthKes:number;cashPaidThisMonthKes:number};
 capabilities:{canIssueInvoice:boolean;canRecordPayment:boolean;
  canAllocatePayment:boolean;canReconcile:boolean};
};
export type FinanceStatement={
 ok:true;customerId:string;customerName:string;
 fromDate:string;toDate:string;openingBalanceKes:number;
 invoiceChargesKes:number;cashReceivedKes:number;closingBalanceKes:number;
 entries:Array<{id:string;date:string;reference:string;type:string;
  debitKes:number;creditKes:number;balanceKes:number}>;
};
