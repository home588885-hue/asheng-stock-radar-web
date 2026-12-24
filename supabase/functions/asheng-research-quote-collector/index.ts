import {createClient} from "jsr:@supabase/supabase-js@2";
const H={"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const send=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:H});
const url=Deno.env.get("SUPABASE_URL")!,key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
const day=(d:Date)=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const clock=(d:Date)=>new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(d);
Deno.serve(async(req)=>{
 if(req.method!=="POST")return send({ok:false,error:"method"},405);
 const token=req.headers.get("x-research-cron-token")||"";
 if(!token)return send({ok:false,error:"unauthorized"},401);
 const auth=await db.rpc("asheng_research_collector_auth",{p_token:token});
 if(auth.error||auth.data!==true)return send({ok:false,error:"unauthorized"},401);
 const now=new Date(),date=day(now),hhmm=clock(now),weekday=new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Taipei",weekday:"short"}).format(now);
 const [h,m]=hhmm.split(":").map(Number),minute=h*60+m;
 if(["Sat","Sun"].includes(weekday)||minute<770||minute>=800)return send({ok:true,skipped:"outside_window",date,hhmm});
 const {data:latest,error:le}=await db.from("spring_swallow_scan_results").select("as_of").lte("as_of",date).order("as_of",{ascending:false}).limit(1);
 if(le||!latest?.length)return send({ok:false,error:"model_missing"},503);
 const asOf=latest[0].as_of;
 if((Date.parse(date+"T00:00:00Z")-Date.parse(asOf+"T00:00:00Z"))/86400000>4)return send({ok:true,skipped:"stale_model",as_of:asOf});
 const {data:models,error:me}=await db.from("spring_swallow_scan_results").select("stock_id,stock_name,market,score,as_of,metrics").eq("as_of",asOf).order("score",{ascending:false}).limit(500);
 if(me)return send({ok:false,error:"model_query"},503);
 // Prefer signed entry candidates using the same 30-symbol quote budget.
 const {data:priority,error:pe}=await db.from("spring_swallow_scan_results").select("stock_id,stock_name,market,score,as_of,metrics").eq("as_of",asOf).or("metrics->v5->>entry_confirmed.eq.true,metrics->v5->>pending_ready.eq.true,metrics->breakout_retest_no_lower_low->>state.eq.confirmed").order("score",{ascending:false}).limit(30);
 if(pe)console.warn("entry priority query unavailable");
 const signed=(x:any)=>{const m=x.metrics||{};return m.box_strategy?.model_generation==="shanchuan-independent-v2"&&m.box_strategy?.discovery?.as_of===x.as_of&&m.box_strategy?.discovery?.version==="2026-10-16-shanchuan-independent-v2"&&!!m.shanchuan_v2?.mother_child?.lifecycle&&m.chase_risk?.version==="2026-10-20-bias-8-12-15-v1"&&Number(m.ma20)>0;};
 const priorityRows=(pe?[]:(priority||[])).filter(signed).sort((a:any,b:any)=>Number(b.metrics.v5?.entry_confirmed===true)-Number(a.metrics.v5?.entry_confirmed===true));
 const ordinary=(models||[]).filter((x:any)=>{const m=x.metrics||{},c=m.ma_cluster||{};return c.all_rising===true&&c.above_all_mas===true&&Number(m.ma20)>0&&Number(m.avg_volume_20_lots)>=500&&Number(x.score)>=70});
 const candidates=[...new Map([...priorityRows.slice(0,10),...ordinary,...priorityRows].map((x:any)=>[String(x.stock_id),x])).values()].slice(0,30);
 if(!candidates.length)return send({ok:true,as_of:asOf,candidates:0,saved:0});
 const symbols=candidates.map((x:any)=>x.stock_id+":"+(String(x.market).toLowerCase().includes("tpex")?"otc":"tse")).join(",");
 const response=await fetch(url+"/functions/v1/asheng-live-quotes?symbols="+encodeURIComponent(symbols),{signal:AbortSignal.timeout(12000)});
 if(!response.ok)return send({ok:false,error:"quote_http"},502);
 const body=await response.json(),byId=new Map((body.quotes||[]).map((q:any)=>[String(q.stock_id),q]));
 // Existing quote snapshots only. A continuous research observation is NOT formal permission.
 const {data:priorQuotes,error:qe}=await db.from("asheng_research_quote_samples").select("stock_id,quote_minute,model_as_of,entry_evidence").eq("quote_date",date).eq("model_as_of",asOf).order("quote_minute",{ascending:false}).limit(900);
 const history=new Map<string,any[]>();
 if(!qe)for(const q of priorQuotes||[]){const id=String(q.stock_id);const a=history.get(id)||[];a.push(q);history.set(id,a);}
 const rows:any[]=[];
 for(const x of candidates){const q:any=byId.get(String(x.stock_id));if(!q||q.has_today_trade!==true||String(q.quote_date)!==date.replace(/-/g,""))continue;
 const mt=String(q.quote_time||"").match(/^(\d{1,2}):(\d{2})/);if(!mt)continue;
 const qm=Number(mt[1])*60+Number(mt[2]);if(qm<770||qm>=800||minute-qm>5||qm>minute+1)continue;
 const p=Number(q.price),v=Number(q.volume_lots);if(!(p>0&&v>=0))continue;
 const mm=x.metrics||{},gap=(p/Number(mm.ma20)-1)*100,maxGap=Number(mm.chase_risk?.limit);
 const researchPriceRisk=signed(x)&&mm.position_1y_pct!=null&&mm.position_1y_pct!==""&&Number(mm.ma10)>0&&Number(mm.ma60)>0&&p>=Math.max(Number(mm.ma10),Number(mm.ma20),Number(mm.ma60))&&Number.isFinite(maxGap)&&maxGap>0&&gap<=maxGap&&Number(mm.position_1y_pct)>=0&&Number(mm.position_1y_pct)<85&&v>=1000&&mm.entry_candle_guard?.weak_after_breakout!==true&&mm.holding_management?.strong_breakdown!==true;
 const prior=(history.get(String(x.stock_id))||[]).filter(q=>q.quote_minute<qm).sort((a,b)=>b.quote_minute-a.quote_minute);
 let first=qm,points=researchPriceRisk?1:0;
 if(researchPriceRisk&&!qe)for(const old of prior){if(first-old.quote_minute>4||old.entry_evidence?.version!=="2026-12-24-background-entry-evidence-v1"||old.entry_evidence?.research_price_risk!==true)break;first=old.quote_minute;points++;}
 rows.push({stock_id:x.stock_id,stock_name:x.stock_name,quote_date:date,quote_minute:qm,model_as_of:asOf,price:p,open_price:q.open,prev_close:q.prev_close,high_price:q.high,volume_lots:Math.round(v),ma20:Number(x.metrics.ma20),quote_source:"TWSE MIS",entry_evidence:{version:"2026-12-24-background-entry-evidence-v1",model_version:x.metrics.model?.version??null,route:x.metrics.v5?.entry_confirmed===true?"v5_rebreak":x.metrics.v5?.pending_ready===true?"v5_pending":x.metrics.breakout_retest_no_lower_low?.state==="confirmed"?"breakout_retest":"strong_watch",v5_confirmed:x.metrics.v5?.entry_confirmed===true,chip_status:x.metrics.v5?.chip_score==null?"missing":x.metrics.v5?.chip_pass===true?"pass":"fail",retest_confirmed:x.metrics.breakout_retest_no_lower_low?.state==="confirmed",price_above_three:Number(x.metrics.ma10)>0&&Number(x.metrics.ma60)>0&&p>=Math.max(Number(x.metrics.ma10),Number(x.metrics.ma20),Number(x.metrics.ma60)),bias20_pct:(p/Number(x.metrics.ma20)-1)*100,volume_1000_pass:v>=1000,model_chase_pass:x.metrics.chase_risk?.pass===true,research_price_risk:researchPriceRisk,research_sequence_minutes:qm-first,research_sequence_points:points,research_sequence_confirmed:researchPriceRisk&&points>=4&&qm-first>=12,formal_buy_authorized:false,classification:"research_quote_only"}});}
 if(!rows.length)return send({ok:true,as_of:asOf,candidates:candidates.length,saved:0,reason:"no_fresh_trades"});
 const {error:we}=await db.from("asheng_research_quote_samples").upsert(rows,{onConflict:"stock_id,quote_date,quote_minute",ignoreDuplicates:true});
 if(we)return send({ok:false,error:"persist_failed",detail:we.message},503);
 return send({ok:true,as_of:asOf,candidates:candidates.length,saved:rows.length,date,hhmm});
});