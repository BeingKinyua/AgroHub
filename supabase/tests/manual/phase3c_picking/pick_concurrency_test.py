import subprocess,json,time,uuid,traceback,datetime
DB=['docker','exec','-i','supabase_db_AgroHub','psql','-X','-v','ON_ERROR_STOP=1','-At','-U','postgres','-d','postgres']
ACTOR='8160267c-40eb-472b-93d4-dee5c738cac3'
PRODUCT='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3'
TODAY=subprocess.run(DB,input="select timezone('Africa/Nairobi',now())::date;",text=True,capture_output=True,check=True).stdout.strip()
RUN=str(uuid.uuid4())[:6]
results=[]
def sql(q,timeout=45):
 p=subprocess.run(DB,input=q,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
 if p.returncode:raise RuntimeError('SQL error '+p.stderr.strip()[:500]+'\n'+p.stdout[:200])
 return p.stdout.strip()
def auth():return f"select set_config('request.jwt.claim.sub','{ACTOR}',true),set_config('request.jwt.claims','{{\"sub\":\"{ACTOR}\",\"role\":\"authenticated\"}}',true);"
def jsonrow(s):
 return json.loads(next(z for z in s.splitlines() if z.startswith('{')))
def make_order(qty=500):
 data=json.dumps(dict(customer_id='CUS-201',channel='Institutional Contract',status='Confirmed',requested_delivery_date=(datetime.date.fromisoformat(TODAY)+datetime.timedelta(days=7)).isoformat(),lines=[dict(product_id=PRODUCT,quantity=qty,unit_price_kes=150)]))
 o=jsonrow(sql(f"begin;{auth()}select public.create_customer_order('{data}'::jsonb);commit;"))
 return (o['orderId'],o['lines'][0]['id'])
def reserve(wh,line,qty,key,hold=0,rollback=False):
 p=dict(order_line_id=line,warehouse_id=wh,quantity=qty,idempotency_key=RUN+'-'+key)
 q=f"begin;{auth()}select public.reserve_order_stock('{json.dumps(p)}'::jsonb);"
 if hold:q+=f"select pg_sleep({hold});"
 return q+('rollback;' if rollback else 'commit;')
def pick(req,qty,key,hold=0,rollback=False):
 p=dict(reservation_request_id=req,quantity=qty,idempotency_key=RUN+'-'+key)
 q=f"begin;{auth()}select public.pick_order_stock('{json.dumps(p)}'::jsonb);"
 if hold:q+=f"select pg_sleep({hold});"
 return q+('rollback;' if rollback else 'commit;')
def release(req,qty,key,hold=0,rollback=False):
 p=dict(reservation_request_id=req,quantity=qty,idempotency_key=RUN+'-'+key)
 q=f"begin;{auth()}select public.release_order_stock('{json.dumps(p)}'::jsonb);"
 if hold:q+=f"select pg_sleep({hold});"
 return q+('rollback;' if rollback else 'commit;')
def runpair(name,a,b):
 first=subprocess.Popen(DB,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
 first.stdin.write(a);first.stdin.close();time.sleep(.4)
 t=time.monotonic()
 second=subprocess.Popen(DB,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
 try:
  out2,err2=second.communicate(input=b,timeout=35)
  elapsed=time.monotonic()-t
  out1=first.stdout.read();err1=first.stderr.read();first.wait(timeout=20)
 finally:
  if first.poll() is None:first.kill()
  if second.poll() is None:second.kill()
 print(name,'A exit',first.returncode,'B exit',second.returncode,'B wait',round(elapsed,2),
  'B err',err2.strip().splitlines()[:1],flush=True)
 return dict(a=first.returncode,b=second.returncode,sec=elapsed,out1=out1,out2=out2,err1=err1,err2=err2)
def fixture(i,b1=250,b2=250):
 wh=f'TEST-PKC-{RUN}-{i:02d}'
 sql(f"""insert into public.warehouses(id,name,code,zone_type,status)values('{wh}','Picking concurrency test','PKC{RUN}{i:02d}','Ambient','Active');
 insert into public.stock_batches(id,batch_number,product_id,warehouse_id,bin_code,supplier_id,received_date,expiry_date,available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank)
 values ('{wh}-A','{wh}-A','{PRODUCT}','{wh}','A','SUP-0001','{TODAY}'::date-5,'{TODAY}'::date+5,{b1},0,120,'Approved',1),
 ('{wh}-B','{wh}-B','{PRODUCT}','{wh}','B','SUP-0001','{TODAY}'::date-3,'{TODAY}'::date+12,{b2},0,120,'Approved',2);""")
 orders=[make_order(),make_order()]
 return wh,orders
def create_res(wh,line,qty,key):
 return jsonrow(sql(reserve(wh,line,qty,key)))['reservationRequestId']
def cleanup(wh,orders):
 ids=','.join("'"+i+"'" for i,l in orders)
 sql(f"""begin;
 delete from public.audit_logs where entity_type='Stock Picking' and entity_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.audit_logs where entity_type='Stock Reservation Release' and entity_id in (select id::text from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.audit_logs where entity_type='Stock Reservation' and entity_id in (select id::text from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.fulfillment_sources where order_id in ({ids});
 delete from public.stock_picking_lines where picking_request_id in (select id from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.stock_movements where reference_type='Stock Picking' and reference_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids}));
 delete from public.stock_reservation_release_lines where release_id in (select id from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id in ({ids})));
 delete from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id in ({ids}));
 delete from public.stock_reservations where order_id in ({ids});
 delete from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id in ({ids}));
 delete from public.audit_logs where entity_type='Customer Order' and entity_id in ({ids});
 delete from public.customer_order_lines where order_id in ({ids});
 delete from public.orders where id in ({ids});
 delete from public.stock_batches where warehouse_id='{wh}';
 delete from public.warehouses where id='{wh}';
 commit;""")
def reconcile(wh):
 return sql(f"""select count(*) from public.stock_batches b
 left join(select batch_id,sum(reserved_qty-picked_qty-released_qty) qty
 from public.stock_reservations group by batch_id) s on s.batch_id=b.id
 where b.warehouse_id='{wh}' and (b.reserved_qty<>coalesce(s.qty,0)
 or b.reserved_qty>b.available_qty or b.available_qty<0);""")=='0'
def count_picked(req):
 return float(sql(f"select coalesce(sum(picked_qty),0) from public.stock_reservations where reservation_request_id='{req}';"))
def case(i,fn):
 wh=None;orders=[]
 try:
  wh,orders=fixture(i)
  passed,explanation=fn(wh,orders)
  passed=bool(passed and reconcile(wh))
  results.append((i,passed,explanation))
  print('CON-%02d'%i,'PASS' if passed else 'FAIL',explanation,flush=True)
 except Exception as e:
  results.append((i,False,str(e)[:180]))
  print('CON-%02d ERROR'%i,repr(e),flush=True)
 finally:
  if wh:
   try:cleanup(wh,orders);print('CON-%02d CLEANUP OK'%i,flush=True)
   except Exception as e:print('CON-%02d CLEANUP FAILED'%i,repr(e),flush=True);results[-1]=(i,False,'Cleanup failed: '+str(e)[:120])
def c1(wh,orders):
 req=create_res(wh,orders[0][1],300,'c1-seed')
 r=runpair('CON01 same reservation competing picks',pick(req,200,'c1-a',3),pick(req,200,'c1-b'))
 return r['a']==0 and r['b']!=0 and r['sec']>1.8 and count_picked(req)==200,'second rejected, 200kg picked'
def c2(wh,orders):
 req=create_res(wh,orders[0][1],200,'c2-seed')
 r=runpair('CON02 pick vs release same reservation',pick(req,150,'c2-p',3),release(req,150,'c2-r'))
 return r['a']==0 and r['b']!=0 and r['sec']>1.8 and count_picked(req)==150,'release cannot exceed remaining 50kg'
def c3(wh,orders):
 a=create_res(wh,orders[0][1],200,'c3-a-res')
 b=create_res(wh,orders[1][1],200,'c3-b-res')
 r=runpair('CON03 two reservations same physical batch',pick(a,200,'c3-a',3),pick(b,200,'c3-b'))
 physical=sql(f"select sum(available_qty) from public.stock_batches where warehouse_id='{wh}'")
 return r['a']==0 and r['b']==0 and r['sec']>1.8 and physical=='100.000','both picks deducted 400kg, physical 100kg'
def c4(wh,orders):
 req=create_res(wh,orders[0][1],100,'c4-seed')
 r=runpair('CON04 identical idempotent picks',pick(req,100,'c4-shared',3),pick(req,100,'c4-shared'))
 return r['a']==0 and r['b']==0 and r['sec']>1.8 and '"replayed": true' in r['out2'].lower() and count_picked(req)==100,'one pick and one replay'
def c5(wh,orders):
 req=create_res(wh,orders[0][1],200,'c5-seed')
 r=runpair('CON05 same idempotency key different qty',pick(req,100,'c5-shared',3),pick(req,120,'c5-shared'))
 return r['a']==0 and r['b']!=0 and 'different payload' in r['err2'] and count_picked(req)==100,'conflict rejected'
def c6(wh,orders):
 req=create_res(wh,orders[0][1],200,'c6-seed')
 r=runpair('CON06 rolled back pick vs waiting pick',pick(req,100,'c6-rollback',3,True),pick(req,100,'c6-next'))
 return r['a']==0 and r['b']==0 and r['sec']>1.8 and count_picked(req)==100,'rollback restores capacity'
def c7(wh,orders):
 req=create_res(wh,orders[0][1],350,'c7-seed')
 r=runpair('CON07 multi-batch double pick',pick(req,300,'c7-a',3),pick(req,200,'c7-b'))
 parts=len(jsonrow(r['out1'])['allocations']) if r['a']==0 else 0
 return r['a']==0 and r['b']!=0 and r['sec']>1.8 and parts==2 and count_picked(req)==300,'two batches used; second denied'
def c8(wh,orders):
 req=create_res(wh,orders[0][1],200,'c8-seed')
 r=runpair('CON08 picking vs new reservation',pick(req,200,'c8-pick',3),reserve(wh,orders[1][1],200,'c8-new'))
 totals=sql(f"select sum(available_qty),sum(reserved_qty) from public.stock_batches where warehouse_id='{wh}'")
 return r['a']==0 and r['b']==0 and r['sec']>1.8 and totals=='300.000|200.000','ATP remains 100kg'
def c9(wh,orders):
 req=create_res(wh,orders[0][1],200,'c9-seed')
 change=f"begin;update public.warehouses set status='Inactive' where id='{wh}';commit;"
 r=runpair('CON09 pick vs warehouse deactivation',pick(req,100,'c9-pick',3),change)
 denied=False
 try:sql(pick(req,25,'c9-after-inactive'))
 except Exception as e:denied='inactive' in str(e).lower()
 return r['a']==0 and r['b']==0 and r['sec']>1.8 and denied,'first pick completes; next pick denied after warehouse inactive'
def c10(wh,orders):
 req=create_res(wh,orders[0][1],100,'c10-seed')
 change=f"begin;update public.stock_batches set quality_status='Quarantined' where id='{wh}-A';select pg_sleep(3);commit;"
 r=runpair('CON10 quarantine while pick waits',change,pick(req,50,'c10-pick'))
 released=jsonrow(sql(release(req,100,'c10-release')))
 return r['a']==0 and r['b']!=0 and r['sec']>1.8 and 'expired, unapproved' in r['err2'] and released['releasedQuantity']==100,'unsafe batch blocked, reserved 100kg releasable'
for i,fn in enumerate([c1,c2,c3,c4,c5,c6,c7,c8,c9,c10],1):
 case(i,fn)
print('RESULTS',results,flush=True)
print('SUMMARY',sum(1 for i,p,d in results if p),'/',len(results),'passed',flush=True)
if len(results)!=10 or any(not passed for _,passed,_ in results):
 raise SystemExit(1)
