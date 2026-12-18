"""Phase 3C.4 two-session tests; local Supabase only.
Reuses the tested isolated-fixture and PostgreSQL-session harness from Phase 3C.3.4.
"""
import json
from pathlib import Path

source = Path(__file__).resolve().parents[1] / "phase3c_picking" / "pick_concurrency_test.py"
content = source.read_text(encoding="utf-8")
assert "def c1(" in content, "Prior concurrency harness has changed: review before running"
exec(compile(content.split("def c1(")[0], str(source), "exec"), globals())

# A deterministic barrier. The first session must have posted its mutation
# and entered pg_sleep WHILE ITS TRANSACTION HOLDS THE ROW LOCK before the
# contending session is opened. Process startup timing alone is not evidence.
def runpair(name, a, b):
    # The first session acquires the synchronization advisory lock only
    # AFTER the inventory mutation. Six seconds leaves a reliable test window.
    a = a.replace("select pg_sleep(3);",
                  "select pg_advisory_xact_lock(741852);select pg_sleep(6);")
    first = subprocess.Popen(DB, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True)
    first.stdin.write(a)
    first.stdin.close()
    try:
        for attempt in range(60):
            executing = sql("select pg_try_advisory_lock(741852);")
            if executing == "f":
                break
            time.sleep(.08)
        else:
            raise RuntimeError("First transaction did not acquire its lock and enter the hold barrier")
        started=time.monotonic()
        second=subprocess.Popen(DB, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True)
        try:
            out2,err2=second.communicate(input=b,timeout=35)
        finally:
            if second.poll() is None:second.kill()
        elapsed=time.monotonic()-started
        out1=first.stdout.read();err1=first.stderr.read()
        first.wait(timeout=20)
        print(name,"A exit",first.returncode,"B exit",second.returncode,
              "B wait",round(elapsed,2),"B err",err2.strip().splitlines()[:1],flush=True)
        return dict(a=first.returncode,b=second.returncode,sec=elapsed,
                    out1=out1,out2=out2,err1=err1,err2=err2)
    finally:
        if first.poll() is None:first.kill()

def control(batch_id,action,qty,key,dst=None,hold=0,rollback=False):
    payload=dict(action=action,batch_id=batch_id,reason="Phase 3C4 concurrent inventory control test",
        idempotency_key=RUN+"-"+key)
    if action=="reconcile":payload["counted_qty"]=qty
    else:payload["quantity"]=qty
    if dst is not None:payload["destination_warehouse_id"]=dst
    q=f"begin;{auth()}select public.apply_stock_control('{json.dumps(payload)}'::jsonb);"
    if hold:q+=f"select pg_sleep({hold});"
    return q+("rollback;" if rollback else "commit;")

def controls_fixture(i):
    wh,orders=fixture(i)
    dest=f"TEST-CC-D-{RUN}-{i:02d}"
    sql(f"""insert into public.warehouses(id,name,code,zone_type,status)
       values('{dest}','Control destination warehouse','CC{RUN}{i:02d}','Ambient','Active');""")
    return wh,dest,orders

def controls_cleanup(wh,dest,orders):
    sql(f"""begin;
     delete from public.stock_movements where reference_type='Stock Control'
      and reference_id in (select id::text from public.stock_control_operations
       where source_warehouse_id in ('{wh}','{dest}'));
     delete from public.audit_logs where entity_type='Stock Control'
      and entity_id in (select id::text from public.stock_control_operations
       where source_warehouse_id in ('{wh}','{dest}'));
     delete from public.stock_control_operations
      where source_warehouse_id in ('{wh}','{dest}');
     delete from public.stock_batches where source_stock_batch_id is not null
      and warehouse_id in ('{wh}','{dest}');
     delete from public.stock_batches where warehouse_id='{dest}';
     delete from public.warehouses where id='{dest}';
     commit;""")
    cleanup(wh,orders)

def physical(batch):
    return float(sql(f"select available_qty from public.stock_batches where id='{batch}';"))

def ctlcase(i,func):
    wh=dest=None;orders=[]
    try:
        wh,dest,orders=controls_fixture(i)
        passed,detail=func(wh,dest,orders)
        passed=bool(passed and reconcile(wh) and reconcile(dest))
        results.append((i,passed,detail))
        print(f"CTL-CON-{i:02d}", "PASS" if passed else "FAIL",detail,flush=True)
    except Exception as e:
        results.append((i,False,str(e)[:160]))
        print(f"CTL-CON-{i:02d} ERROR",repr(e),flush=True)
    finally:
        if wh:
            try:controls_cleanup(wh,dest,orders);print(f"CTL-CON-{i:02d} CLEANUP OK",flush=True)
            except Exception as e:
                results[-1]=(i,False,"Cleanup failed: "+str(e)[:120])
                print(f"CTL-CON-{i:02d} CLEANUP FAILED",repr(e),flush=True)

def c1(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL01 simultaneous positive and negative adjustment",
        control(a,"adjust",30,"c1-up",hold=3),control(a,"adjust",-20,"c1-down"))
    return r["a"]==r["b"]==0 and r["sec"]>1.8 and physical(a)==260,"both adjustments serializable; on hand 260"

def c2(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL02 wastage vs overshooting adjustment",
        control(a,"wastage",200,"c2-waste",hold=3),control(a,"adjust",-100,"c2-adjust"))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>1.8 and physical(a)==50,"second operation rejected, on hand 50"

def c3(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL03 two transfers of same batch",
        control(a,"transfer",200,"c3-transfer-one",dst,3),
        control(a,"transfer",100,"c3-transfer-two",dst))
    total=float(sql(f"select coalesce(sum(available_qty),0) from public.stock_batches where warehouse_id='{dst}';"))
    signed=float(sql(f"""select coalesce(sum(quantity_delta),0) from public.stock_movements
      where reference_type='Stock Control' and movement_type='Transfer'
      and from_warehouse_id='{wh}';"""))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>1.8 and physical(a)==50 and total==200 and signed==0,"one transfer, paired ledger sum 0"

def c4(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL04 cycle count vs wastage",
        control(a,"reconcile",200,"c4-count",hold=3),
        control(a,"wastage",30,"c4-waste"))
    return r["a"]==r["b"]==0 and r["sec"]>1.8 and physical(a)==170,"count 200 then wastage 30"

def c5(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL05 identical control idempotency",
        control(a,"adjust",25,"c5-shared",hold=3),
        control(a,"adjust",25,"c5-shared"))
    return r["a"]==r["b"]==0 and r["sec"]>1.8 and '"replayed": true' in r["out2"].lower() and physical(a)==275,"exactly one adjustment and replay"

def c6(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL06 conflicting idempotency key",
        control(a,"adjust",25,"c6-shared",hold=3),
        control(a,"adjust",26,"c6-shared"))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>1.8 and "different payload" in r["err2"] and physical(a)==275,"changed payload rejected"

def c7(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL07 rollback restores physical availability",
        control(a,"adjust",50,"c7-rollback",hold=3,rollback=True),
        control(a,"wastage",20,"c7-next"))
    return r["a"]==r["b"]==0 and r["sec"]>1.8 and physical(a)==230,"rolled-back adjustment not posted"

def c8(wh,dst,orders):
    a=wh+"-A"
    r=runpair("CTL08 reservation vs competing transfer",
        reserve(wh,orders[0][1],200,"c8-reserve",hold=3),
        control(a,"transfer",100,"c8-transfer",dst))
    reserved=float(sql(f"select reserved_qty from public.stock_batches where id='{a}';"))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>1.8 and physical(a)==250 and reserved==200,"transfer cannot consume 200 committed units"

def c9(wh,dst,orders):
    a=wh+"-A"
    other=dst+"-SOURCE"
    sql(f"""insert into public.stock_batches(
      id,batch_number,product_id,warehouse_id,bin_code,received_date,expiry_date,
      available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank)
      values('{other}','{other}','{PRODUCT}','{dst}','C1',
       '{TODAY}'::date-2,'{TODAY}'::date+30,250,0,120,'Approved',1);""")
    r=runpair("CTL09 opposing warehouse transfers",
        control(a,"transfer",90,"c9-forward",dst,hold=3),
        control(other,"transfer",110,"c9-backward",wh))
    total=float(sql(f"select coalesce(sum(available_qty),0) from public.stock_batches where warehouse_id in ('{wh}','{dst}');"))
    return r["a"]==r["b"]==0 and total==750,"opposing transfers avoid deadlock, total 750"

def c10(wh,dst,orders):
    a=wh+"-A"
    req=create_res(wh,orders[0][1],150,"c10-res")
    r=runpair("CTL10 physical pick vs competing wastage",
        pick(req,100,"c10-pick",hold=3),
        control(a,"wastage",120,"c10-waste"))
    reserved=float(sql(f"select reserved_qty from public.stock_batches where id='{a}';"))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>1.8 and physical(a)==150 and reserved==50,"post-pick reserved 50 protected"

for i,fn in enumerate([c1,c2,c3,c4,c5,c6,c7,c8,c9,c10],1):
    ctlcase(i,fn)
print("SUMMARY",sum(p for _,p,_ in results),"/",len(results),"passed",flush=True)
if len(results)!=10 or any(not p for _,p,_ in results): raise SystemExit(1)
