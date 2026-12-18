"""Phase 3D local two-session concurrency. Explicit PostgreSQL lock-held barrier.
Uses only temporary local fixtures and cleans before exit.
"""
from pathlib import Path
import json,time,subprocess,datetime,uuid
previous=Path(__file__).resolve().parents[1]/"phase3c_picking"/"pick_concurrency_test.py"
source=previous.read_text(encoding="utf-8")
exec(compile(source.split("def c1(")[0],str(previous),"exec"),globals())
HOLD=852963

def command(action,key,payload,hold=False,rollback=False):
    data={"action":action,"idempotencyKey":RUN+"-"+key,**payload}
    q="begin;"+auth()+"select public.fulfillment_action('"+json.dumps(data)+"'::jsonb);"
    if hold:q+=f"select pg_advisory_xact_lock({HOLD});select pg_sleep(5);"
    return q+("rollback;" if rollback else "commit;")

def run_contenders(name,a,b):
    one=subprocess.Popen(DB,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    one.stdin.write(a);one.stdin.close()
    try:
        for i in range(90):
            if sql(f"select pg_try_advisory_lock({HOLD});")=="f":break
            time.sleep(.075)
        else:
            raise RuntimeError("First transaction never entered lock-held barrier")
        t=time.monotonic()
        two=subprocess.run(DB,input=b,text=True,capture_output=True,timeout=30)
        elapsed=time.monotonic()-t
        out1=one.stdout.read();err1=one.stderr.read()
        one.wait(timeout=20)
        print(name,"A",one.returncode,"B",two.returncode,
            "B wait",round(elapsed,2),flush=True)
        return dict(a=one.returncode,b=two.returncode,sec=elapsed,out1=out1,
                    out2=two.stdout,err1=err1,err2=two.stderr)
    finally:
        if one.poll() is None:one.kill()

def action(action,key,**fields):
    return jsonrow(sql(command(action,key,fields)))

def prepare(i):
    wh,orders=fixture(i,b1=250,b2=250)
    order_id,line_id=orders[0]
    req=create_res(wh,line_id,200,f"{i}-res")
    sql(pick(req,200,f"{i}-pick"))
    return dict(wh=wh,orders=orders,orderId=order_id,lineId=line_id,req=req)

def prepare_pack(c,quant=200,key="seed"):
    return action("pack",key,orderId=c["orderId"],
       lines=[dict(orderLineId=c["lineId"],quantity=quant)])["packId"]

def prepare_run(c,quant=200):
    packid=prepare_pack(c,quant,"run-pack")
    driver=action("register_driver","driver-"+str(c["i"]),
       fullName="Phase ThreeD Test Driver",licenseNumber=f"CD-{RUN}-{c['i']}")
    vehicle=action("register_vehicle","vehicle-"+str(c["i"]),
       registration=f"CV-{RUN}-{c['i']}",capacityKg=400)
    run=action("schedule","schedule-"+str(c["i"]),driverId=driver["driverId"],
      vehicleId=vehicle["vehicleId"],
      deliveryDate=(datetime.date.fromisoformat(TODAY)+datetime.timedelta(days=1)).isoformat(),
      stops=[dict(packId=packid,deliveryAddress="Nairobi test delivery address")])
    return run["runId"]

def prepare_dispatched(c):
    run=prepare_run(c)
    action("dispatch","dispatch-"+str(c["i"]),runId=run)
    stop=sql("select id from public.delivery_run_stops where run_id='"+run+"';")
    dispatches=sql("select id,dispatched_qty from public.delivery_dispatch_lines where stop_id='"+stop+"';")
    parts=[tuple(row.split("|")) for row in dispatches.splitlines()]
    return run,stop,parts

def prepare_pod(c):
    run,stop,lines=prepare_dispatched(c)
    pod=action("record_pod","pod-"+str(c["i"]),stopId=stop,recipientName="Local Recipient",
      lines=[dict(dispatchLineId=i,receivedQty=float(q),acceptedQty=float(q)-10,
         rejectedQty=10) for i,q in lines])
    return pod["podId"],run,stop

def cleanup_all(c):
    ids=",".join("'"+i+"'" for i,l in c["orders"])
    wh=c["wh"]
    # Preserve the source-pick physical ledger until AFTER deleting fulfillment attribution.
    sql(f"""begin;
     delete from public.delivery_billing_handoff_lines where handoff_id in
      (select id from public.delivery_billing_handoffs where order_id in ({ids}));
     delete from public.delivery_billing_handoffs where order_id in ({ids});
     delete from public.delivery_replacement_cases where order_id in ({ids});
     delete from public.delivery_pod_lines where pod_id in
      (select id from public.delivery_pods where order_id in ({ids}));
     delete from public.delivery_pods where order_id in ({ids});
     delete from public.delivery_dispatch_lines where stop_id in
      (select id from public.delivery_run_stops where order_id in ({ids}));
     delete from public.delivery_run_stops where order_id in ({ids});
     delete from public.delivery_runs r where not exists(
      select 1 from public.delivery_run_stops s where s.run_id=r.id)
      and (id in (select (response_payload->>'runId')::uuid
       from public.fulfillment_operation_requests
       where idempotency_key like '{RUN}-%' and response_payload ? 'runId')
       or driver_id in (select id from public.fleet_drivers
         where license_number ilike 'CD-{RUN}-%'));
     delete from public.fulfillment_pack_lines where pack_id in
      (select id from public.fulfillment_packs where order_id in ({ids}));
     delete from public.fulfillment_packs where order_id in ({ids});
     delete from public.fulfillment_sources where order_id in ({ids});
     delete from public.audit_logs where entity_type='Fulfillment Operation'
      and before_state->>'idempotencyKey' like '{RUN}-%';
     delete from public.fulfillment_operation_requests where idempotency_key like '{RUN}-%';
     delete from public.fleet_drivers where license_number ilike 'CD-{RUN}-%';
     delete from public.fleet_vehicles where registration ilike 'CV-{RUN}-%';
     commit;""")
    cleanup(wh,c["orders"])

def case(i,fn):
    c=None
    try:
        c=prepare(i);c["i"]=i
        good,msg=fn(c)
        good=good and reconcile(c["wh"])
        results.append((i,good,msg))
        print(f"PHASE3D-CON-{i:02}", "PASS" if good else "FAIL",msg,flush=True)
    except Exception as e:
        print(f"PHASE3D-CON-{i:02} ERROR",repr(e),flush=True)
        results.append((i,False,str(e)[:190]))
    finally:
        if c:
            try:cleanup_all(c);print(f"PHASE3D-CON-{i:02} CLEANUP OK",flush=True)
            except Exception as e:
                results[-1]=(i,False,"Cleanup failed "+str(e)[:180])
                print(f"PHASE3D-CON-{i:02} CLEANUP FAILED",repr(e),flush=True)

def c1(c):
    a=command("pack","same-order-A",{"orderId":c["orderId"],"lines":[
      dict(orderLineId=c["lineId"],quantity=150)]},hold=True)
    b=command("pack","same-order-B",{"orderId":c["orderId"],"lines":[
      dict(orderLineId=c["lineId"],quantity=100)]})
    r=run_contenders("Pack same source overcommit",a,b)
    total=sql(f"""select coalesce(sum(pl.quantity),0) from public.fulfillment_pack_lines pl
      join public.fulfillment_packs p on p.id=pl.pack_id where p.order_id='{c["orderId"]}';""")
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3 and float(total)==150,"Overlapping packs limited to verified supply"

def c2(c):
    payload=dict(orderId=c["orderId"],lines=[dict(orderLineId=c["lineId"],quantity=100)])
    r=run_contenders("Same-key pack replay",
      command("pack","same-key",payload,hold=True),
      command("pack","same-key",payload))
    count=sql(f"select count(*) from public.fulfillment_packs where order_id='{c['orderId']}';")
    return r["a"]==r["b"]==0 and r["sec"]>3 and count=="1" and '"replayed": true' in r["out2"].lower(),"One pack and safe retry"

def c3(c):
    payload=dict(orderId=c["orderId"],lines=[dict(orderLineId=c["lineId"],quantity=100)])
    other=dict(orderId=c["orderId"],lines=[dict(orderLineId=c["lineId"],quantity=120)])
    r=run_contenders("Conflicting pack key",
      command("pack","shared",payload,hold=True),
      command("pack","shared",other))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3 and "different" in r["err2"].lower(),"Changed payload cannot reuse commit key"

def c4(c):
    payload=dict(orderId=c["orderId"],lines=[dict(orderLineId=c["lineId"],quantity=100)])
    r=run_contenders("Rolled back pack versus waiting pack",
      command("pack","rollback-a",payload,hold=True,rollback=True),
      command("pack","rollback-b",payload))
    qty=sql(f"""select coalesce(sum(quantity),0) from public.fulfillment_pack_lines
      where pack_id in(select id from public.fulfillment_packs where order_id='{c['orderId']}');""")
    return r["a"]==r["b"]==0 and r["sec"]>3 and float(qty)==100,"Rolled-back pack did not consume source"

def c5(c):
    pack=prepare_pack(c,200,"schedule-first-pack")
    d1=action("register_driver","d1",fullName="Driver One",
       licenseNumber=f"CD-{RUN}-{c['i']}-1")["driverId"]
    v1=action("register_vehicle","v1",registration=f"CV-{RUN}-{c['i']}-1",
       capacityKg=400)["vehicleId"]
    v2=action("register_vehicle","v2",registration=f"CV-{RUN}-{c['i']}-2",
       capacityKg=400)["vehicleId"]
    day=(datetime.date.fromisoformat(TODAY)+datetime.timedelta(days=1)).isoformat()
    # Two distinct runs have separate vehicles but share a driver and day.
    # Test the partial unique index directly to isolate its concurrency behavior.
    first=f"begin;insert into public.delivery_runs(driver_id,vehicle_id,delivery_date,created_by) values('{d1}','{v1}','{day}','{ACTOR}');select pg_advisory_xact_lock({HOLD});select pg_sleep(5);commit;"
    second=f"begin;insert into public.delivery_runs(driver_id,vehicle_id,delivery_date,created_by) values('{d1}','{v2}','{day}','{ACTOR}');commit;"
    r=run_contenders("Driver-date double assignment",first,second)
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3,"Unique driver-date row lock"

def c6(c):
    run=prepare_run(c)
    r=run_contenders("Concurrent dispatch of same run",
      command("dispatch","dispatch-a",{"runId":run},hold=True),
      command("dispatch","dispatch-b",{"runId":run}))
    rows=sql(f"""select count(*) from public.delivery_dispatch_lines dl join
       public.delivery_run_stops s on s.id=dl.stop_id where s.run_id='{run}';""")
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3 and rows=="1","Run dispatched once"

def c7(c):
    run,stop,lines=prepare_dispatched(c)
    payload=dict(stopId=stop,recipientName="Recipient Test",lines=[
      dict(dispatchLineId=i,receivedQty=float(q),acceptedQty=float(q),rejectedQty=0)
      for i,q in lines])
    r=run_contenders("Concurrent duplicate POD",
      command("record_pod","pod-a",payload,hold=True),
      command("record_pod","pod-b",payload))
    rows=sql(f"select count(*) from public.delivery_pods where stop_id='{stop}';")
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3 and rows=="1","Stop has exactly one POD"

def c8(c):
    pod,run,stop=prepare_pod(c)
    payload=dict(podId=pod,resolution="Accept Final Quantities",
       resolutionNotes="Customer acknowledged damaged goods")
    r=run_contenders("Concurrent POD verification",
      command("verify_pod","verify-a",payload,hold=True),
      command("verify_pod","verify-b",payload))
    rows=sql(f"select count(*) from public.delivery_billing_handoffs where pod_id='{pod}';")
    fulfilled=float(sql(f"select fulfilled_quantity from public.customer_order_lines where id='{c['lineId']}';"))
    return r["a"]==0 and r["b"]!=0 and r["sec"]>3 and rows=="1" and fulfilled==190,"Exactly-once accepted quantity and billing"

for i,fn in enumerate([c1,c2,c3,c4,c5,c6,c7,c8],1):
    case(i,fn)
print("SUMMARY",sum(ok for _,ok,_ in results),"/",len(results),"passed",flush=True)
if len(results)!=8 or not all(ok for _,ok,_ in results):raise SystemExit(1)
