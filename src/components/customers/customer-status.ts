import type {CustomerRecord} from "./customer-model";

export type CustomerException = "Renewal Pending" | "Expired" | "Suspended" | "Under Review";
export const customerExceptionFilters:CustomerException[] = ["Renewal Pending","Expired","Suspended","Under Review"];
export function customerException(customer:Pick<CustomerRecord,"status"|"contract_status">):CustomerException|null {
 const lifecycle=(customer.status??"").toLowerCase();
 const contract=(customer.contract_status??"").toLowerCase();
 if(lifecycle.includes("suspend")||contract.includes("suspend"))return "Suspended";
 if(contract.includes("renewal pending")||contract.includes("renewal due"))return "Renewal Pending";
 if(contract.includes("expired"))return "Expired";
 if(contract.includes("under review")||lifecycle.includes("pending"))return "Under Review";
 return null;
}
export function customerExceptionCounts(customers:CustomerRecord[]){
 const counts:Record<CustomerException,number>={"Renewal Pending":0,"Expired":0,"Suspended":0,"Under Review":0};
 for(const customer of customers){const flag=customerException(customer);if(flag)counts[flag]++;}
 return counts;
}
export function customerLifecycle(customer:Pick<CustomerRecord,"status">){
 return customer.status==="Paused"?"Inactive":customer.status;
}
export function nextExpectedDate(last:string|null,cadence:string|null):string|null{
 if(!last)return null;
 const increment:Record<string,number>={"Daily":1,"Twice Weekly":4,"Weekly":7,"Monthly":30};
 const days=increment[cadence??""];if(!days)return null;
 const value=new Date(last.slice(0,10)+"T12:00:00Z");
 value.setUTCDate(value.getUTCDate()+days);
 return value.toISOString().slice(0,10);
}
