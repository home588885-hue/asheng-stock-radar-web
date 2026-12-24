// Observed actionable UI signals only. This function never scans, changes holdings,
// computes a new trading permission, or sends orders.
const H: Record<string,string> = {
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Methods":"POST,GET,OPTIONS",
  "Access-Control-Allow-Headers":"authorization,apikey,x-client-info,content-type",
  "Content-Type":"application/json; charset=utf-8",
  "Cache-Control":"no-store"
};
const out=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:H});
const url=Deno.env.get("SUPABASE_URL")||"";
const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
const symbol=/^[0-9A-Z.-]{2,12}$/;
const date=/^\d{4}-\d{2}-\d{2}$/;
const n=(v:unknown,max=100000000)=>v===null||v===""||v===undefined?null:
  Number.isFinite(Number(v)) && Math.abs(Number(v))<=max?Number(v):null;
function headers(extra:Record<string,string>={}):Record<string,string>{
  return {apikey:secret,...(secret.startsWith("sb_")?{}:{Authorization:"Bearer "+secret}),
    "Content-Type":"application/json",...extra};
}
async function rows(path:string,options:RequestInit={}){
  const r=await fetch(url+"/rest/v1/"+path,{...options,headers:{...headers(),...(options.headers||{})}});
  return {ok:r.ok,status:r.status,data:r.ok?await r.json().catch(()=>[]):null};
}
const taipeiDate=()=>new Intl.DateTimeFormat("en-CA",
  {timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
Deno.serve(async (req:Request)=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:H});
  if(req.method==="GET")return out({ok:true,service:"radar_trade_signal_history",write_only:true});
  if(req.method!=="POST")return out({ok:false,error:"method_not_allowed"},405);
  if(!url||!secret||!anon)return out({ok:false,error:"server_configuration_missing"},503);
  const authorization=req.headers.get("Authorization")||"";
  if(!/^Bearer \S+$/i.test(authorization))return out({ok:false,error:"unauthorized"},401);
  const who=await fetch(url+"/auth/v1/user",{headers:{apikey:anon,Authorization:authorization}});
  if(!who.ok)return out({ok:false,error:"unauthorized"},401);
  const user=await who.json().catch(()=>null);
  const userId=String(user?.id||"");
  if(!/^[a-f0-9-]{36}$/i.test(userId))return out({ok:false,error:"unauthorized"},401);
  const mem=await rows("radar_memberships?select=role,status,current_period_end&user_id=eq."+encodeURIComponent(userId)+"&limit=1");
  if(!mem.ok)return out({ok:false,error:"membership_unavailable"},503);
  const membership=mem.data?.[0];
  const allowed=membership?.role==="admin" ||
    (["trialing","active"].includes(String(membership?.status||"")) &&
      (!membership?.current_period_end || Date.parse(membership.current_period_end)>Date.now()));
  if(!allowed)return out({ok:false,error:"forbidden"},403);
  let body:any;
  try{body=await req.json()}catch{return out({ok:false,error:"invalid_json"},400)}
  const id=String(body?.stock_id||"").trim().toUpperCase();
  const type=String(body?.signal_type||"");
  const label=String(body?.signal_label||"").trim().slice(0,160);
  const asOf=String(body?.model_as_of||"");
  const day=String(body?.signal_date||"");
  const source=String(body?.source||"");
  const price=n(body?.price,100000);
  if(!symbol.test(id)||!["trial","buy","add"].includes(type)||!label ||
    !date.test(day)||!date.test(asOf)||!["C","S"].includes(source)||price===null||price<=0)
    return out({ok:false,error:"invalid_signal"},400);
  // Capture only ACTUAL displayed actionable labels, not research or no-buy descriptions.
  const trial=type==="trial" &&
    /^(?:🎯 第一根可試單|🟠 可小量試單|🔵 盤中起漲｜可小量試單|🧪 可試單)/u.test(label);
  // Owner-authorized manual UI observations, never independent validation or execution.
  const route=String(body?.manual_route||"");
  const buy=type==="buy"&&source==="C"&&label.startsWith("🟢 手動放行買點｜")&&["v5_rebreak","strong_entry","breakout_retest"].includes(route);
  if(type==="buy"&&!buy)return out({ok:false,error:"manual_observation_required"},409);
  const add=type==="add" &&
    /^(?:🟠 可評估加碼|🟢 可加碼)/u.test(label);
  if(!trial&&!buy&&!add)return out({ok:false,error:"non_actionable_label"},400);
  const now=taipeiDate();
  const validDay=source==="C"?day===now:day===asOf &&
    Math.abs(Date.parse(now+"T00:00:00Z")-Date.parse(day+"T00:00:00Z"))<8*86400000;
  if(!validDay)return out({ok:false,error:"stale_signal_date"},409);
  const model=await rows("spring_swallow_scan_results?select=stock_id,as_of,metrics&stock_id=eq."+encodeURIComponent(id)+"&order=as_of.desc&limit=1");
  if(!model.ok)return out({ok:false,error:"model_unavailable"},503);
  if(String(model.data?.[0]?.as_of||"")!==asOf)return out({ok:false,error:"model_snapshot_changed"},409);
  if(buy){
    const m=model.data?.[0]?.metrics||{},r=m.breakout_retest_no_lower_low||{};
    const ma=[m.ma10,m.ma20,m.ma60].map(Number),lots=n(body?.volume_lots),pos=m.position_1y_pct==null?NaN:Number(m.position_1y_pct);
    const qt=String(body?.quote_time||"").match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    const tm=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date()).split(":").map(Number);
    const nowMinute=tm[0]*60+tm[1],quoteMinute=qt?Number(qt[1])*60+Number(qt[2]):-1;
    if(m.box_strategy?.model_generation!=="shanchuan-independent-v2"||m.box_strategy?.discovery?.version!=="2026-10-16-shanchuan-independent-v2"||m.chase_rule_version!=="2026-10-20-bias-8-12-15-v1"||m.chase_risk?.version!=="2026-10-20-bias-8-12-15-v1"||!ma.every(v=>v>0&&Number.isFinite(v))||price<Math.max(...ma)||lots===null||lots<1000||quoteMinute<540||nowMinute>=800||nowMinute<quoteMinute||nowMinute-quoteMinute>5)return out({ok:false,error:"manual_observation_invalid"},409);
    if(route==="v5_rebreak"&&m.v5?.entry_confirmed!==true)return out({ok:false,error:"route_not_confirmed"},409);
    if(route==="breakout_retest"&&(r.version!=="2026-12-22-breakout-retest-no-lower-low-v1"||r.as_of!==asOf||r.state!=="confirmed"||r.eligible!==true||r.risk_pass!==true||r.higher_low!==true||r.higher_high!==true||r.volume_contraction!==true||!(Number(r.rebreak_trigger)>0)||price<Number(r.rebreak_trigger)))return out({ok:false,error:"route_not_confirmed"},409);
    const large=new Set('2330 2454 2308 2317 3711 2383 2303 3037 2891 2881 2345 2882 1303 2327 3017 2887 2382 2885 2360 2059 6669 2886 2884 3231 2408 2344 2357 2301 2412 2890 2883 3008 2880 2892 3665 1216 3443 3653 7769 4958 2368 2395 6446 2449 5880 8046 2603 4904 3045 6505'.split(' '));
    const cap=large.has(id)||m.verified_cap_tier==="large"?8:m.verified_cap_tier==="small_spike"?15:12;
    if((price/ma[1]-1)*100>cap+1e-9||m.entry_candle_guard?.weak_after_breakout===true||m.holding_management?.strong_breakdown===true)return out({ok:false,error:"manual_price_risk"},409);
    if(route!=="strong_entry"&&(!Number.isFinite(pos)||pos<0||pos>=85))return out({ok:false,error:"position_risk"},409);
  }
  const data={
    user_id:userId,stock_id:id,stock_name:String(body?.stock_name||"").slice(0,100),
    signal_type:type,signal_label:label,signal_date:day,model_as_of:asOf,source,
    quote_time:String(body?.quote_time||"").slice(0,48)||null,price,
    ma5:n(body?.ma5),ma10:n(body?.ma10),ma20:n(body?.ma20),ma60:n(body?.ma60),
    volume_lots:n(body?.volume_lots),avg20_volume_lots:n(body?.avg20_volume_lots),
    volume_ratio:n(body?.volume_ratio,10000),holding_cost:n(body?.holding_cost,100000),
    pnl_pct:n(body?.pnl_pct,100000),reason:String(body?.reason||"").slice(0,700),
    evidence:{method:"ui_render_observation_v1",client_reported:true,...(buy?{manual_override:true,manual_override_id:"2026-12-24-user-override-v1",validation_status:"unverified",route,server_verified_buy:false}:{}),
      model_version:String(body?.model_version||"").slice(0,90),
      holding_add_kind:String(body?.holding_add_kind||"").slice(0,160),
      ma20_distance_pct:n(body?.ma20_distance_pct,10000),
      stop_warning_preserved:true,
      quote_date:source==="C"?day:null}
  };
  const path="radar_trade_signal_history?on_conflict="+
    "user_id,stock_id,signal_type,signal_date,source,signal_label";
  const wrote=await fetch(url+"/rest/v1/"+path,{method:"POST",
    headers:headers({Prefer:"resolution=ignore-duplicates,return=minimal"}),
    body:JSON.stringify(data)});
  if(!wrote.ok)return out({ok:false,error:"history_write_failed",status:wrote.status},503);
  return out({ok:true,saved:true,signal_date:day,stock_id:id,signal_type:type});
});