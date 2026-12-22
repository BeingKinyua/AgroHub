import assert from "node:assert/strict";
import {
 inventoryQuerySchema, inventoryRpcArgs, inventoryQueryString,
 inventoryTabs, inventoryRisks, getInventoryRiskLabel,
} from "../contract";
let passed = 0;
const check = (condition: boolean, label: string) => {
 assert(condition,label);passed++;
};
const valid = (input: Record<string, unknown>) => {
 const result=inventoryQuerySchema.safeParse(input);
 assert(result.success, JSON.stringify(result.error?.issues ?? []));
 passed++;return result.data;
};
const invalid = (input: Record<string, unknown>) => {
 check(!inventoryQuerySchema.safeParse(input).success,"Invalid inventory query rejected");
};
const defaults=valid({});
check(defaults.tab==="direct"&&defaults.page===1&&defaults.pageSize===30,"Safe default query");
check(defaults.warehouseId===""&&defaults.search===""&&defaults.risk==="all","No implicit warehouse or risk");
for(const tab of inventoryTabs) {
 const result=valid({tab});
 check(result.tab===tab,"Tab roundtrip "+tab);
}
for(const risk of inventoryRisks) {
 check(valid({tab:"batches",risk}).risk===risk,"Risk roundtrip "+risk);
}
for(const test of [
 {tab:"not-a-tab"},{tab:null},{risk:"broken"},
 {page:"0"},{page:"-1"},{page:"1.2"},{page:"10001"},
 {pageSize:"0"},{pageSize:"51"},{pageSize:"3.1"},
 {warehouseId:"x".repeat(161)},{search:"x".repeat(121)},
 {unexpected:"not in the contract"},
])invalid(test);
check(valid({page:"12",pageSize:"40",warehouseId:"  WH-001  "}).warehouseId==="WH-001",
 "String pagination and trimmed warehouse ID");
const example=valid({
 tab:"batches",warehouseId:"WH-001",risk:"expiring",
 search:"  fresh rice  ",page:"2",pageSize:"30",
});
check(example.search==="fresh rice","Search normalized");
const args=inventoryRpcArgs(example);
check(args.p_tab==="batches" && args.p_warehouse_id==="WH-001", "Wh-scoped database RPC");
check(args.p_risk==="expiring"&&args.p_page===2&&args.p_page_size===30,
 "Pagination passed through unchanged");
check(args.p_search==="fresh rice","Normalized search passed to RPC");
const query=new URLSearchParams(inventoryQueryString(example));
check(query.get("tab")==="batches"&&query.get("warehouseId")==="WH-001","Query URL contains warehouse");
check(query.get("search")==="fresh rice"&&query.get("risk")==="expiring","Query URL contains risk");
check(query.get("page")==="2"&&query.get("pageSize")==="30","Query URL page cap");
const directQuery=new URLSearchParams(inventoryQueryString(valid({tab:"direct",risk:"expired"})));
check(!directQuery.has("risk"),"Non-batch tab never exports stale risk filter");
check(inventoryRpcArgs(defaults).p_warehouse_id===null,"Empty warehouse becomes null");
check(getInventoryRiskLabel("all",null,true,"Approved","2026-12-18")==="Eligible","Non-expiring eligible stock");
check(getInventoryRiskLabel("all",null,true,"Approved","2026-12-18",0)==="Fully reserved / no ATP","Fully reserved eligible batch flagged");
check(getInventoryRiskLabel("all",null,false,"Approved","2026-12-18")==="Not eligible for allocation","RLS-independent ineligibility label");
check(getInventoryRiskLabel("all",null,true,"Quarantined","2026-12-18")==="Quarantined / quality hold","Quality hold has precedence");
check(getInventoryRiskLabel("all","2026-12-17",true,"Approved","2026-12-18")==="Expired","Expired label");
check(getInventoryRiskLabel("all","2026-12-18",true,"Approved","2026-12-18")==="Expiring within 7 days","Same-day expiration included");
check(getInventoryRiskLabel("all","2026-12-25",true,"Approved","2026-12-18")==="Expiring within 7 days","Seven-day expiry boundary inclusive");
check(getInventoryRiskLabel("all","2026-12-26",true,"Approved","2026-12-18")==="Eligible","Eight-day expiry boundary excluded");
console.log(`Inventory persistent-module contract: ${passed} checks passed.`);
