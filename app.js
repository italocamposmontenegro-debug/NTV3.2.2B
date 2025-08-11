(function(){
'use strict';
const $=(s)=>document.querySelector(s), now=()=>new Date().toISOString();
const logs=[]; const log=(metric,val,unit,params={})=>logs.push({ts:now(),metric,val,unit,params});

// ---------- Permisos y osciloscopio ----------
let havePerm=false, Hz=0;
const scope=$('#scope'), sctx=scope?scope.getContext('2d'):null;
function sizeCanvas(c){ if(!c) return; c.width=c.clientWidth; c.height=180; }
sizeCanvas(scope); addEventListener('resize',()=>sizeCanvas(scope));

const tone=$('#tone'); function beep(){ try{ tone.currentTime=0; tone.play().catch(()=>{});}catch(e){} }

$('#btnPerm')?.addEventListener('click', async ()=>{
  try{
    if(typeof DeviceMotionEvent!=='undefined' && typeof DeviceMotionEvent.requestPermission==='function'){
      const st=await DeviceMotionEvent.requestPermission(); havePerm=(st==='granted');
    } else { havePerm=true; }
  }catch(e){ havePerm=false; }
  $('#permState').textContent='Estado: '+(havePerm?'concedido':'denegado');
});

let last=performance.now(), n=0, bucket=performance.now();
let scopeBuf=[];

// ---------- Estados de módulos ----------
let trRun=false, amRun=false, rhRun=false, swRun=false, cbRun=false;
let trBuf=[], trFs=50;
let angle=0, lastT=null, vpkList=[], rangeList=[], lastSign=0, cycStart=null, cycVpk=0;
let beats=[], moves=[], rhTimer=null, period=1000;
let pitch=0, roll=0, lastS=null, path=0, SWBUF=[];
let cbV=[], cbA=[], cbAxis='beta', cThr=30, cRange=40, cBpm=70;

// ---------- Utilidades ----------
function clamp(v,a,b){ return Math.max(a,Math.min(b,v)); }
function bpFactory(fs){ const HP=2,LP=15, a_hp=Math.exp(-2*Math.PI*HP/fs), a_lp=Math.exp(-2*Math.PI*LP/fs); let yhp=0,ylp=0; return x=>{ yhp=a_hp*yhp+(1-a_hp)*x; const y=x-yhp; ylp=a_lp*ylp+(1-a_lp)*y; return ylp; }; }
function pkFreq(x,fs){ let c=0; for(let i=1;i<x.length;i++){ const s1=x[i-1], s2=x[i]; if((s1<=0&&s2>0)||(s1>=0&&s2<0)) c++; } const T=x.length/fs; return c/(2*T); }
function relPow(raw,bp){ const m=raw.reduce((a,b)=>a+b,0)/raw.length; const vt=raw.reduce((a,b)=>a+(b-m)*(b-m),0)/raw.length; const mb=bp.reduce((a,b)=>a+b,0)/bp.length; const vb=bp.reduce((a,b)=>a+(b-mb)*(b-mb),0)/bp.length; return vt>0?100*vb/vt:0; }
function mean(a){ return a.length? a.reduce((x,y)=>x+y,0)/a.length : NaN; }
function sd(a){ const m=mean(a); if(!a.length) return NaN; return Math.sqrt(a.reduce((x,y)=>x+(y-m)*(y-m),0)/a.length); }

// ---------- Listeners de botones ----------
$('#trStart')?.addEventListener('click', ()=>{ if(!havePerm) return alert('Otorga permiso'); trRun=true; $('#trStart').disabled=true; $('#trStop').disabled=false; trBuf=[]; trFs=Hz||50; });
$('#trStop')?.addEventListener('click', ()=>{ trRun=false; $('#trStart').disabled=false; $('#trStop').disabled=true; });

$('#amStart')?.addEventListener('click', ()=>{ if(!havePerm) return alert('Otorga permiso'); amRun=true; $('#amStart').disabled=true; $('#amStop').disabled=false; angle=0; lastT=null; vpkList=[]; rangeList=[]; lastSign=0; cycStart=null; cycVpk=0; });
$('#amStop')?.addEventListener('click', ()=>{ amRun=false; $('#amStart').disabled=false; $('#amStop').disabled=true; });

$('#rhStart')?.addEventListener('click', ()=>{
  if(!havePerm) return alert('Otorga permiso'); rhRun=true; $('#rhStart').disabled=true; $('#rhStop').disabled=false;
  beats=[]; moves=[]; const bpm=parseInt($('#rhBpm').value||'70',10); period=60000/bpm;
  const first=performance.now(); beats.push(first);
  if(rhTimer) clearInterval(rhTimer);
  rhTimer=setInterval(()=>{ const t=performance.now(); beats.push(t); const fl=$('#rhFlash'); if(fl){ fl.style.background='#C9A646'; setTimeout(()=>fl.style.background='transparent',90); } if($('#rhClick').value==='on'){ beep(); } if(beats.length>2048) beats.shift(); }, period);
});
$('#rhStop')?.addEventListener('click', ()=>{ rhRun=false; $('#rhStart').disabled=false; $('#rhStop').disabled=true; clearInterval(rhTimer); rhTimer=null; });

$('#swStart')?.addEventListener('click', ()=>{ if(!havePerm) return alert('Otorga permiso'); swRun=true; $('#swStart').disabled=true; $('#swStop').disabled=false; pitch=0; roll=0; lastS=null; path=0; SWBUF.length=0; });
$('#swStop')?.addEventListener('click', ()=>{ swRun=false; $('#swStart').disabled=false; $('#swStop').disabled=true; });

$('#cbStart')?.addEventListener('click', ()=>{ if(!havePerm) return alert('Otorga permiso'); cbRun=true; $('#cbStart').disabled=true; $('#cbStop').disabled=false; $('#cbApply').disabled=true; cbV=[]; cbA=[]; cbAxis=$('#cbAxis').value; });
$('#cbStop')?.addEventListener('click', ()=>{ cbRun=false; $('#cbStart').disabled=false; $('#cbStop').disabled=true; $('#cbApply').disabled=false; });
$('#cbApply')?.addEventListener('click', ()=>{ $('#amThresh').value=Math.round(cThr); $('#rhBpm').value=Math.round(cBpm); });

// ---------- Devicemotion único ----------
const trPlot=$('#trPlot'), trc=trPlot?trPlot.getContext('2d'):null; sizeCanvas(trPlot);
const amPlot=$('#amPlot'), amc=amPlot?amPlot.getContext('2d'):null; sizeCanvas(amPlot);
const rhPlot=$('#rhPlot'), rhc=rhPlot?rhPlot.getContext('2d'):null; sizeCanvas(rhPlot);
const swPlot=$('#swPlot'), swc=swPlot?swPlot.getContext('2d'):null; sizeCanvas(swPlot);
const cbPlot=$('#cbPlot'), cbc=cbPlot?cbPlot.getContext('2d'):null; sizeCanvas(cbPlot);

addEventListener('resize', ()=>{ [trPlot,amPlot,rhPlot,swPlot,cbPlot].forEach(sizeCanvas); });

window.addEventListener('devicemotion',(e)=>{
  if(!havePerm) return;
  const a=e.accelerationIncludingGravity||e.acceleration||{x:0,y:0,z:0};
  const g=e.rotationRate||{beta:0,gamma:0};
  // frecuencia de muestreo estimada
  const t=performance.now(); const dt=(t-last)/1000; last=t; n++; if(t-bucket>1000){ Hz=n/((t-bucket)/1000); n=0; bucket=t; $('#hz').textContent=Hz.toFixed(1)+' Hz'; }
  // scope general
  if(sctx){
    const mag=Math.sqrt((a.x||0)**2+(a.y||0)**2+(a.z||0)**2);
    scopeBuf.push(mag); if(scopeBuf.length>512) scopeBuf.shift();
    sctx.clearRect(0,0,scope.width,scope.height);
    sctx.beginPath();
    for(let i=0;i<scopeBuf.length;i++){ const x=i*(scope.width/512); const y=scope.height*0.5 - scopeBuf[i]*8; sctx.lineTo(x,y); }
    sctx.strokeStyle='#C9A646'; sctx.lineWidth=2; sctx.stroke();
  }
  $('#acc').textContent=`${(a.x||0).toFixed(2)}, ${(a.y||0).toFixed(2)}, ${(a.z||0).toFixed(2)}`;
  $('#gyro').textContent=`β ${(g.beta||0).toFixed(1)}, γ ${(g.gamma||0).toFixed(1)}`;

  // --- Tremor ---
  if(trRun && trc){
    const mag=Math.sqrt((a.x||0)**2+(a.y||0)**2+(a.z||0)**2);
    trBuf.push(mag); if(trBuf.length>(trFs*10)) trBuf.shift();
    trc.clearRect(0,0,trPlot.width,trPlot.height);
    trc.beginPath();
    for(let i=0;i<trBuf.length;i++){ const x=i*(trPlot.width/Math.max(1,trBuf.length-1)); const y=trPlot.height*0.5 - trBuf[i]*8; trc.lineTo(x,y); }
    trc.strokeStyle='#7FBF7F'; trc.lineWidth=2; trc.stroke();
    if(trBuf.length>=Math.max(16,(Hz||50)*2)){
      const fs=trFs||Hz||50; const bp=bpFactory(fs); const band=trBuf.map(bp);
      const f0=pkFreq(band.slice(-Math.min(band.length,fs*3)),fs);
      const p=relPow(trBuf,band);
      const mband=band.reduce((x,y)=>x+y,0)/band.length;
      const v=band.reduce((x,y)=>x+(y-mband)*(y-mband),0)/band.length;
      $('#trFp').textContent=isFinite(f0)?f0.toFixed(2)+' Hz':'—';
      $('#trPow').textContent=isFinite(p)?p.toFixed(1)+' %':'—';
      $('#trVar').textContent=isFinite(v)?v.toFixed(3):'—';
      log('freq_pico_hz', Number(isFinite(f0)?f0.toFixed(2):NaN),'Hz',{});
      log('potencia_3_12_pct', Number(isFinite(p)?p.toFixed(1):NaN),'%',{});
    }
  }

  // --- Amplitud ---
  if(amRun && amc){
    const axis=$('#amAxis').value; const dps=(axis==='beta'?(g.beta||0):(g.gamma||0));
    const thr=parseFloat($('#amThresh').value||'30');
    const t2=performance.now(); const dtt= lastT? (t2-lastT)/1000 : 0; lastT=t2;
    angle += dps*dtt; angle = clamp(angle,-720,720);
    const sign=Math.abs(dps)>=thr ? (dps>0?1:-1) : 0;
    if(sign!=0) cycVpk=Math.max(cycVpk,Math.abs(dps));
    if(lastSign==0 && sign!=0) cycStart=angle;
    if(lastSign!=0 && sign==0 && cycStart!=null){
      const r=Math.abs(angle-cycStart);
      rangeList.push(r); vpkList.push(cycVpk); cycStart=null; cycVpk=0;
      if(rangeList.length>40){ rangeList.shift(); vpkList.shift(); }
      const meanR=mean(rangeList);
      const sdR=sd(rangeList);
      const cv=meanR>0?100*sdR/meanR:0;
      $('#amRange').textContent=isFinite(meanR)?meanR.toFixed(1)+' °':'—';
      $('#amVpk').textContent=vpkList.length?(mean(vpkList)).toFixed(0)+' °/s':'—';
      $('#amCV').textContent=isFinite(cv)?cv.toFixed(1)+' %':'—';
      log('rango_deg', Number(isFinite(meanR)?meanR.toFixed(2):NaN),'deg',{});
      log('vel_pico_med_deg_s', Number(isFinite(mean(vpkList))?mean(vpkList).toFixed(1):NaN),'deg/s',{});
      log('cv_rango_pct', Number(isFinite(cv)?cv.toFixed(2):NaN),'%',{});
    }
    lastSign=sign;
    if(!window.__am) window.__am={ang:[],spd:[]};
    const D=window.__am; D.ang.push(angle); D.spd.push(dps); if(D.ang.length>512){ D.ang.shift(); D.spd.shift(); }
    amc.clearRect(0,0,amPlot.width,amPlot.height);
    amc.beginPath(); for(let i=0;i<D.ang.length;i++){ const x=i*(amPlot.width/512); const y=amPlot.height*0.5 - D.ang[i]; amc.lineTo(x,y); } amc.strokeStyle='#C9A646'; amc.lineWidth=2; amc.stroke();
    amc.beginPath(); for(let i=0;i<D.spd.length;i++){ const x=i*(amPlot.width/512); const y=amPlot.height*0.5 - D.spd[i]*0.5; amc.lineTo(x,y); } amc.strokeStyle='#7FBF7F'; amc.lineWidth=1.5; amc.stroke();
  }

  // --- Ritmo ---
  if(rhRun && rhc){
    const axis=$('#rhAxis').value; const dps=(axis==='beta'?(g.beta||0):(g.gamma||0)); const thr=parseFloat($('#rhThresh').value||'25');
    const t3=performance.now();
    if(Math.abs(dps)>=thr && Math.abs(dps)<=thr*1.2){ moves.push(t3); if(moves.length>2048) moves.shift(); }
    const nowt=performance.now(), W=rhPlot.width, windowMs=4000, left=nowt-windowMs;
    rhc.clearRect(0,0,rhPlot.width,rhPlot.height);
    rhc.strokeStyle='#444'; rhc.beginPath();
    for(const bt of beats){ if(bt>=left){ const x=(bt-left)/windowMs*W; rhc.moveTo(x,0); rhc.lineTo(x,rhPlot.height); } }
    rhc.stroke();
    rhc.fillStyle='#7FBF7F';
    for(const mt of moves){ if(mt>=left){ const x=(mt-left)/windowMs*W; rhc.fillRect(x-2,rhPlot.height*0.2,4,rhPlot.height*0.6); } }
    // stats
    if(moves.length>=3 && beats.length>=2){
      function nearDiff(ti){ const first=beats[0]; const k=Math.round((ti-first)/period); const b=first+k*period; return ti-b; }
      const diffs=moves.map(nearDiff).filter(x=>isFinite(x));
      if(diffs.length){
        const m=mean(diffs), s=sd(diffs), on=100*diffs.filter(d=>Math.abs(d)<=80).length/diffs.length;
        $('#rhMean').textContent=Math.round(m)+' ms';
        $('#rhSD').textContent=Math.round(s)+' ms';
        $('#rhOn').textContent=on.toFixed(0)+' %';
        log('desfase_medio_ms', Number(Math.round(m)),'ms',{});
        log('sd_desfase_ms', Number(Math.round(s)),'ms',{});
        log('porc_onbeat', Number(on.toFixed(0)),'%',{});
      }
    }
  }

  // --- Sway ---
  if(swRun && swc){
    const t4=performance.now(); const dts= lastS? (t4-lastS)/1000 : 0; lastS=t4;
    pitch += (g.beta||0)*dts; roll += (g.gamma||0)*dts;
    SWBUF.push({p:pitch,r:roll}); if(SWBUF.length>800) SWBUF.shift();
    if(SWBUF.length>1){ const a=SWBUF[SWBUF.length-2], b=SWBUF[SWBUF.length-1]; path+=Math.hypot(b.p-a.p,b.r-a.r); }
    swc.clearRect(0,0,swPlot.width,swPlot.height); swc.beginPath();
    for(let i=0;i<SWBUF.length;i++){ const x=swPlot.width*0.5+SWBUF[i].r; const y=swPlot.height*0.5-SWBUF[i].p; if(i===0) swc.moveTo(x,y); else swc.lineTo(x,y); }
    swc.strokeStyle='#C9A646'; swc.lineWidth=2; swc.stroke();
    if(SWBUF.length>=10){
      const mp = SWBUF.reduce((a,b)=>a+b.p,0)/SWBUF.length, mr = SWBUF.reduce((a,b)=>a+b.r,0)/SWBUF.length;
      const rp = Math.sqrt(SWBUF.reduce((a,b)=>a+(b.p-mp)*(b.p-mp),0)/SWBUF.length);
      const rr = Math.sqrt(SWBUF.reduce((a,b)=>a+(b.r-mr)*(b.r-mr),0)/SWBUF.length);
      const rms = Math.hypot(rp, rr);
      let sp=0,sr=0,spr=0; for(const v of SWBUF){ sp+=(v.p-mp)*(v.p-mp); sr+=(v.r-mr)*(v.r-mr); spr+=(v.p-mp)*(v.r-mr);} sp/=SWBUF.length; sr/=SWBUF.length; spr/=SWBUF.length;
      const det = sp*sr - spr*spr; const area = Math.max(0, Math.PI*Math.sqrt(Math.max(0,det)));
      $('#swRms').textContent=rms.toFixed(1)+' °'; $('#swPath').textContent=path.toFixed(0)+' °'; $('#swArea').textContent=area.toFixed(1)+' u²';
      log('rms_deg', Number(rms.toFixed(2)),'deg',{}); log('path_deg', Number(path.toFixed(1)),'deg',{}); log('area_u2', Number(area.toFixed(2)),'u2',{});
    }
  }

  // --- Calibración ---
  if(cbRun && cbc){
    const dps=(cbAxis==='beta'?(g.beta||0):(g.gamma||0));
    cbV.push(Math.abs(dps)); if(cbV.length>2048) cbV.shift();
    const ang=(cbA.length? cbA[cbA.length-1]:0)+dps*(1/Math.max(1,Hz)); cbA.push(ang); if(cbA.length>2048) cbA.shift();
    cbc.clearRect(0,0,cbPlot.width,cbPlot.height);
    cbc.beginPath(); for(let i=0;i<cbV.length;i++){ const x=i*(cbPlot.width/2048); const y=cbPlot.height*0.5 - cbV[i]*0.5; cbc.lineTo(x,y); } cbc.strokeStyle='#C9A646'; cbc.stroke();
    // estimaciones
    const arr=cbV.slice(-Math.min(1024,cbV.length)).slice().sort((a,b)=>a-b);
    const p80=arr[Math.floor(arr.length*0.8)]||30; cThr=Math.max(10,Math.min(120,p80));
    const A=cbA.slice(-Math.min(1024,cbA.length)).slice().sort((a,b)=>a-b);
    const q25=A[Math.floor(A.length*0.25)]||0, q75=A[Math.floor(A.length*0.75)]||0; cRange=Math.max(20,Math.min(180,Math.abs(q75-q25)));
    // bpm aproximado por cruces
    let crosses=0; for(let i=1;i<cbV.length;i++){ if((cbV[i-1]<cThr && cbV[i]>=cThr)||(cbV[i-1]>cThr && cbV[i]<=cThr)) crosses++; }
    const secs = cbV.length/Math.max(1,Hz); cBpm = Math.max(30, Math.min(180, (crosses/2)/(secs/60) ));
    $('#cbThr').textContent=Math.round(cThr)+' °/s'; $('#cbRange').textContent=Math.round(cRange)+' °'; $('#cbBpm').textContent=Math.round(cBpm);
  }
},{passive:true});

// ---------- Sesión guiada ----------
let ssRun=false, ssTO=null, ss=[], idx=0, left=0;
function preset(name){ return name==='tronco' ? [{m:'sway',d:45},{m:'ritmo',d:60},{m:'amplitud',d:60}] : [{m:'tremor',d:30},{m:'amplitud',d:60},{m:'ritmo',d:90},{m:'sway',d:45}]; }
function startMod(m){ if(m==='tremor') $('#trStart')?.click(); if(m==='amplitud') $('#amStart')?.click(); if(m==='ritmo') $('#rhStart')?.click(); if(m==='sway') $('#swStart')?.click(); }
function stopMod(m){ if(m==='tremor') $('#trStop')?.click(); if(m==='amplitud') $('#amStop')?.click(); if(m==='ritmo') $('#rhStop')?.click(); if(m==='sway') $('#swStop')?.click(); }
function gotoTab(id){ document.querySelectorAll('.tab').forEach(x=>x.classList.remove('active')); document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active')); document.querySelector(`.tab[data-tab="${id}"]`).classList.add('active'); document.getElementById(id).classList.add('active'); }
function show(){ $('#ssNow').textContent= idx<ss.length? ss[idx].m : '—'; $('#ssTime').textContent= left+' s'; }
function tick(){ if(!ssRun) return; left--; show(); if(left<=0){ stopMod(ss[idx].m); idx++; if(idx>=ss.length){ ssRun=false; clearInterval(ssTO); $('#ssStart').disabled=false; $('#ssStop').disabled=true; $('#ssRepeat').disabled=false; beep(); return; } startMod(ss[idx].m); left=ss[idx].d; gotoTab(ss[idx].m==='amplitud'?'amp':(ss[idx].m==='ritmo'?'rhythm':ss[idx].m)); } }
$('#ssStart')?.addEventListener('click', ()=>{ if(!havePerm) return alert('Otorga permiso'); ss=preset($('#ssPreset').value); const bpm=parseInt($('#ssBpm').value||'70',10); $('#rhBpm').value=bpm; idx=0; left=ss[0].d; ssRun=true; $('#ssState').textContent='En curso'; $('#ssStart').disabled=true; $('#ssStop').disabled=false; $('#ssRepeat').disabled=true; gotoTab(ss[0].m==='amplitud'?'amp':(ss[0].m==='ritmo'?'rhythm':ss[0].m)); startMod(ss[0].m); show(); if(ssTO) clearInterval(ssTO); ssTO=setInterval(tick,1000); });
$('#ssStop')?.addEventListener('click', ()=>{ ssRun=false; clearInterval(ssTO); $('#ssState').textContent='Detenida'; $('#ssStart').disabled=false; $('#ssStop').disabled=true; $('#ssRepeat').disabled=false; if(ss[idx]) stopMod(ss[idx].m); });
$('#ssRepeat')?.addEventListener('click', ()=>{ $('#ssStart').click(); });

// ---------- Export CSV ----------
$('#btnExport')?.addEventListener('click', ()=>{
  if(!logs.length) return alert('Sin datos');
  const head=['timestamp','metrica','valor','unidad','params'];
  const rows=logs.map(l=>[l.ts,l.metric,l.val,l.unit,JSON.stringify(l.params)]);
  const csv=[head.join(','),...rows.map(r=>r.map(x=>`"${String(x).replace(/"/g,'""')}"`).join(','))].join('\n');
  const blob=new Blob([csv],{type:'text/csv'});
  const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='neurotouch_sesion.csv'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
});

// ---------- Informe ----------
function pick(metric){ return logs.filter(l=>l.metric===metric).map(l=>Number(l.val)); }
function sectionHTML(title, items){ return `<h3>${title}</h3><ul>`+items.map(s=>`<li>${s}</li>`).join('')+`</ul>`; }
$('#rpBuild')?.addEventListener('click', ()=>{
  const pid=($('#rpPid')?.value||'').trim(), ctx=($('#rpCtx')?.value||'').trim(), date=new Date().toLocaleString();
  const f=pick('freq_pico_hz'), pot=pick('potencia_3_12_pct');
  const rg=pick('rango_deg'), vpk=pick('vel_pico_med_deg_s'), cv=pick('cv_rango_pct');
  const dm=pick('desfase_medio_ms'), sdv=pick('sd_desfase_ms'), onb=pick('porc_onbeat');
  const rms=pick('rms_deg'), path=pick('path_deg'), area=pick('area_u2');
  const html = `
  <div style="display:flex;align-items:center;gap:12px">
    <img src="branding/logo-256.png" style="width:56px;height:56px;border-radius:10px">
    <div><div style="font-weight:900;font-size:18px">NeuroTouch — Informe</div><div style="color:#aaa">Fecha: ${date} · Paciente: ${pid||'—'} · Contexto: ${ctx||'—'}</div></div>
  </div><hr>
  ${sectionHTML('Temblor', [
    \`Frecuencia pico (Hz): media ${isFinite(mean(f))?mean(f).toFixed(2):'—'} · SD ${isFinite(sd(f))?sd(f).toFixed(2):'—'}\`,
    \`Potencia 3–12 Hz (%): media ${isFinite(mean(pot))?mean(pot).toFixed(1):'—'} · SD ${isFinite(sd(pot))?sd(pot).toFixed(1):'—'}\`
  ])}
  ${sectionHTML('Amplitud', [
    \`Rango (°): media ${isFinite(mean(rg))?mean(rg).toFixed(1):'—'} · CV medio ${isFinite(mean(cv))?mean(cv).toFixed(1):'—'}%\`,
    \`Velocidad pico (°/s): media ${isFinite(mean(vpk))?mean(vpk).toFixed(0):'—'}\`
  ])}
  ${sectionHTML('Ritmo', [
    \`Desfase medio (ms): ${isFinite(mean(dm))?mean(dm).toFixed(0):'—'} · SD ${isFinite(mean(sdv))?mean(sdv).toFixed(0):'—'}\`,
    \`% on‑beat: ${isFinite(mean(onb))?mean(onb).toFixed(0):'—'}%\`
  ])}
  ${sectionHTML('Sway', [
    \`RMS (°): ${isFinite(mean(rms))?mean(rms).toFixed(1):'—'}\`,
    \`Path length (°): ${isFinite(mean(path))?mean(path).toFixed(0):'—'}\`,
    \`Área elíptica (u²): ${isFinite(mean(area))?mean(area).toFixed(1):'—'}\`
  ])}
  `;
  $('#rpOut').innerHTML = html;
});
$('#rpPrint')?.addEventListener('click', ()=>{ window.print(); });
$('#rpClear')?.addEventListener('click', ()=>{ $('#rpOut').innerHTML=''; });
})();