export type CustomerRecord = {
  id:string;name:string;segment:string;is_institutional:boolean;contact_person:string;
  email:string;phone:string;county:string;delivery_zone:string;payment_terms:string;
  credit_limit_kes:number;outstanding_balance_kes:number;contract_status:string;
  tender_reference:string|null;recurring_cadence:string|null;status:string;created_at:string;
};
export type CustomerAgreement = {
  id:string;customer_id:string;tender_reference:string;version:number;
  effective_from:string;effective_to:string;status:"Draft"|"Active"|"Superseded"|"Rejected";
  document_path:string|null;document_name:string|null;notes:string;
  created_by:string;approved_by:string|null;approved_at:string|null;created_at:string;
};
export type CustomerAgreementLine = {id:string;agreement_id:string;product_id:string;agreed_price_kes:number};
export type CustomerTouchpoint = {id:string;customer_id:string;channel:string;note:string;follow_up_at:string|null;recorded_at:string};
export type CatalogProduct = {id:string;name:string;sku:string;unit:string};
export type CustomerFormData = Pick<CustomerRecord,"name"|"segment"|"is_institutional"|"contact_person"|"email"|"phone"|"county"|"delivery_zone"|"payment_terms"|"credit_limit_kes"|"contract_status"|"tender_reference"|"recurring_cadence"|"status">;
export const freshCustomer = ():CustomerFormData => ({
 name:"",segment:"School",is_institutional:true,contact_person:"",email:"",phone:"",
 county:"",delivery_zone:"",payment_terms:"Net 30",credit_limit_kes:0,
 contract_status:"Active",tender_reference:null,recurring_cadence:"Weekly",status:"Active",
});
export const kes=(n:number)=>"KES "+Number(n).toLocaleString("en-KE",{maximumFractionDigits:2});
export const dateText=(value:string|null|undefined)=>value?new Date(value.slice(0,10)+"T12:00:00Z").toLocaleDateString("en-KE",{timeZone:"Africa/Nairobi",day:"numeric",month:"short",year:"numeric"}):"Not available";
export type CustomerOrder = {id:string;customerId:string;totalKes:number;date:string;status:string;requestedDate:string};
export const eligibleOrder=(order:CustomerOrder)=>!["Draft","Cancelled"].includes(order.status);
export const cadenceDays:Record<string,number>={"Daily":2,"Twice Weekly":5,"Weekly":10,"Monthly":40};
export function cycleHealth(cadence:string|null,last:string|null,today:string):"On cycle"|"Due soon"|"Off-cycle"|"No history"|"Ad-hoc" {
 if(!last)return "No history";
 const threshold=cadenceDays[cadence??""];
 if(!threshold)return "Ad-hoc";
 const days=Math.floor((Date.parse(today+"T12:00:00Z")-Date.parse(last.slice(0,10)+"T12:00:00Z"))/86400000);
 return days>threshold?"Off-cycle":days>=Math.ceil(threshold*.7)?"Due soon":"On cycle";
}
export function customerInsights(customers:CustomerRecord[],orders:CustomerOrder[],today:string,windowDays=30) {
 const end=Date.parse(today+"T12:00:00Z"), start=end-(windowDays-1)*86400000;
 const eligible=orders.filter(eligibleOrder).filter(o=>{const t=Date.parse(o.date.slice(0,10)+"T12:00:00Z");return t>=start&&t<=end});
 const byCustomer=new Map<string,CustomerOrder[]>();
 for(const o of eligible)byCustomer.set(o.customerId,[...(byCustomer.get(o.customerId)??[]),o]);
 const active=customers.filter(c=>(byCustomer.get(c.id)?.length??0)>0);
 const total=eligible.reduce((a,o)=>a+o.totalKes,0);
 const sums=[...byCustomer.entries()].map(([id,rows])=>({id,total:rows.reduce((s,o)=>s+o.totalKes,0)})).sort((a,b)=>b.total-a.total);
 const retail=active.filter(c=>!c.is_institutional).length;
 const repeated=active.filter(c=>(byCustomer.get(c.id)?.length??0)>=2).length;
 const aov=(institutional:boolean)=>{const subset=eligible.filter(o=>customers.find(c=>c.id===o.customerId)?.is_institutional===institutional);return subset.length?subset.reduce((a,o)=>a+o.totalKes,0)/subset.length:null};
 const acquired=customers.filter(c=>{const first=orders.filter(o=>o.customerId===c.id&&eligibleOrder(o)).sort((a,b)=>a.date.localeCompare(b.date))[0];return first&&Date.parse(first.date.slice(0,10)+"T12:00:00Z")>=start}).length;
 const dormant=customers.filter(c=>c.status==="Active"&&cycleHealth(c.recurring_cadence,orders.filter(o=>o.customerId===c.id&&eligibleOrder(o)).sort((a,b)=>b.date.localeCompare(a.date))[0]?.date??null,today)==="Off-cycle").length;
 return {active:active.length,institutional:active.length-retail,retail,repeated,repeatRate:active.length?100*repeated/active.length:0,
   total,top3Share:total?100*sums.slice(0,3).reduce((a,c)=>a+c.total,0)/total:0,acquired,dormant,
   institutionalAov:aov(true),retailAov:aov(false),sums};
}

export type OperationalCustomerMetric={
 customerId:string;periodOrders:number;periodValueKes:number;
 firstOrderDate:string|null;lastOrderDate:string|null;
 lastVerifiedDeliveryDate:string|null;fillRate:number|null;
};
export function insightsFromOperational(customers:CustomerRecord[],rows:OperationalCustomerMetric[],today:string,period:number) {
 const byId=new Map(rows.map(row=>[row.customerId,row]));
 const active=customers.filter(c=>(byId.get(c.id)?.periodOrders??0)>0);
 const total=rows.reduce((sum,row)=>sum+row.periodValueKes,0);
 const sorted=[...rows].sort((a,b)=>b.periodValueKes-a.periodValueKes);
 const windowStart=Date.parse(today+"T12:00:00Z")-(period-1)*86400000;
 const activeInstitutional=active.filter(c=>c.is_institutional).length;
 const repeated=active.filter(c=>(byId.get(c.id)?.periodOrders??0)>1).length;
 const aov=(institutional:boolean)=>{
  const segment=customers.filter(c=>c.is_institutional===institutional);
  const sum=segment.reduce((a,c)=>a+(byId.get(c.id)?.periodValueKes??0),0);
  const count=segment.reduce((a,c)=>a+(byId.get(c.id)?.periodOrders??0),0);
  return count?sum/count:null;
 };
 const fill=(institutional:boolean)=>{
  const values=customers.filter(c=>c.is_institutional===institutional)
   .map(c=>byId.get(c.id)).filter((row):row is OperationalCustomerMetric=>Boolean(row&&row.periodOrders>0&&row.fillRate!==null));
  return values.length?values.reduce((sum,row)=>sum+(row.fillRate??0),0)/values.length:null;
 };
 return {
  active:active.length,institutional:activeInstitutional,retail:active.length-activeInstitutional,
  repeated,repeatRate:active.length?100*repeated/active.length:0,
  total,top3Share:total?100*sorted.slice(0,3).reduce((a,r)=>a+r.periodValueKes,0)/total:0,
  acquired:rows.filter(r=>r.firstOrderDate&&Date.parse(r.firstOrderDate+"T12:00:00Z")>=windowStart).length,
  dormant:customers.filter(c=>c.status==="Active"&&cycleHealth(c.recurring_cadence,byId.get(c.id)?.lastOrderDate??null,today)==="Off-cycle").length,
  institutionalAov:aov(true),retailAov:aov(false),
  institutionalFillRate:fill(true),retailFillRate:fill(false),
  sums:rows.map(r=>({id:r.customerId,total:r.periodValueKes})),byId,
 };
}
