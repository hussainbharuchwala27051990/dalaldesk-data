/* ====== DalalDesk engine: data, indicators, signals, strategies, backtests, costs, options ====== */
const DD = {};
(function(E){
// ---------- utils ----------
const r2 = x => Math.round(x*100)/100;
const tick = x => Math.round(Math.round(x/0.05)*5)/100;
E.r2 = r2; E.tick = tick;
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;}}
function gauss(rnd){let u=0,v=0;while(u===0)u=rnd();while(v===0)v=rnd();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v);}
const fmtDate = d => d.toISOString().slice(0,10);

// ---------- demo universe (fictional companies, synthetic prices) ----------
E.DEMO_LIST = [
 ['AARAVAUTO','Aarav Auto','Auto',1.1,1840],['BHARATPWR','Bharat Power Grid','Power',0.9,312],
 ['CHAMBALCHEM','Chambal Chemicals','Chemicals',1.0,1260],['DECCANBANK','Deccan Bank','Banks',1.2,1530],
 ['EKTAFMCG','Ekta Consumer','FMCG',0.6,2480],['GANGAPHARMA','Ganga Pharma','Pharma',0.7,980],
 ['HIMALAYAIT','Himalaya Infotech','IT',0.9,3620],['INDUSINFRA','Indus Infra Projects','Infra',1.3,415],
 ['JAIPURMETAL','Jaipur Metals','Metals',1.4,688],['KAVERITEX','Kaveri Textiles','Textiles',1.0,154],
 ['LOTUSFIN','Lotus Finance','NBFC',1.3,742],['MALABARCEM','Malabar Cement','Cement',0.9,8950],
 ['NARMADAOIL','Narmada Energy','Oil & Gas',1.0,1295],['ORCHIDHOTEL','Orchid Hotels','Hospitality',1.2,566]
];
E.makeDemo = function(seed=20261130){
  const rnd = mulberry32(seed), N = 620, days=[];
  let d = new Date(); d.setUTCHours(0,0,0,0);
  while(days.length<N){ const w=d.getUTCDay(); if(w!==0&&w!==6) days.push(fmtDate(d)); d=new Date(d.getTime()-864e5); }
  days.reverse();
  // index returns with regimes
  const idxRet=[]; let regime=0.0006, left=0;
  for(let i=0;i<N;i++){ if(left--<=0){ const p=rnd(); regime = p<0.5?0.0008:p<0.75?-0.0007:0.0001; left=40+Math.floor(rnd()*80);} idxRet.push(regime + 0.0095*gauss(rnd)); }
  const out = {};
  const build = (sym,name,sector,beta,start,isIdx)=>{
    let c=start, bars=[], drift=(rnd()-0.45)*0.0012, vol=0.011+rnd()*0.008, baseV = isIdx?2.5e8:(2e5+rnd()*3e6);
    for(let i=0;i<N;i++){
      if(i%90===0 && !isIdx) drift=(rnd()-0.45)*0.0016;
      const ret = isIdx ? idxRet[i] : beta*idxRet[i] + drift + vol*gauss(rnd)*0.8;
      const o = c*(1+0.003*gauss(rnd)); const cl = c*(1+ret);
      const span = Math.abs(cl-o) + c*(0.004+0.01*rnd())*(isIdx?0.6:1);
      const h = Math.max(o,cl)+span*rnd()*0.7, l = Math.min(o,cl)-span*rnd()*0.7;
      const v = Math.round(baseV*Math.exp(0.35*gauss(rnd))*(1+Math.min(4,Math.abs(ret)/0.012)));
      bars.push({t:days[i],o:tick(o),h:tick(h),l:tick(l),c:tick(cl),v}); c=cl;
    }
    out[sym]={sym,name,sector,bars,demo:true,isIndex:!!isIdx};
  };
  build('NIFTY-DEMO','Demo Index (synthetic)','Index',1,22400,true);
  E.DEMO_LIST.forEach(x=>build(...x,false));
  return out;
};

// ---------- CSV import ----------
function splitCSV(line){const out=[];let cur='',q=false;for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'){if(q&&line[i+1]==='"'){cur+='"';i++;}else q=!q;}else if((ch===','||ch==='\t'||ch===';')&&!q){out.push(cur);cur='';}else cur+=ch;}out.push(cur);return out.map(s=>s.trim());}
const MON={jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
function parseDate(s){
  s=String(s).trim().replace(/"/g,''); if(!s) return null;
  if(/^\d{9,13}$/.test(s)){ let n=+s; if(n<1e11) n*=1000; return fmtDate(new Date(n)); }
  let m;
  if((m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return fmtDate(new Date(Date.UTC(+m[1],+m[2]-1,+m[3])));
  if((m=s.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ,]+(\d{2,4})/))){ let y=+m[3]; if(y<100)y+=2000; const mo=MON[m[2].toLowerCase()]; if(mo==null) return null; return fmtDate(new Date(Date.UTC(y,mo,+m[1]))); }
  if((m=s.match(/^([A-Za-z]{3})[A-Za-z]* (\d{1,2}),? (\d{4})/))){ const mo=MON[m[1].toLowerCase()]; if(mo==null) return null; return fmtDate(new Date(Date.UTC(+m[3],mo,+m[2]))); }
  if((m=s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/))){ let y=+m[3]; if(y<100)y+=2000; return fmtDate(new Date(Date.UTC(y,+m[2]-1,+m[1]))); }
  const d=new Date(s); return isNaN(d)?null:fmtDate(d);
}
const num = s => { const n=parseFloat(String(s).replace(/[",₹\s]/g,'')); return isFinite(n)?n:NaN; };
E.parseCSV = function(text){
  const lines=text.replace(/\r/g,'').split('\n').filter(l=>l.trim());
  if(lines.length<3) throw new Error('Need a header row plus at least two rows of prices.');
  let hi=0; for(let i=0;i<Math.min(5,lines.length);i++){ if(/close/i.test(lines[i])){hi=i;break;} }
  const H=splitCSV(lines[hi]).map(h=>h.toLowerCase().replace(/[^a-z0-9. ]/g,'').trim());
  const find=(tests,avoid)=>H.findIndex(h=>tests.some(t=>t instanceof RegExp?t.test(h):h===t)&&!(avoid&&avoid.test(h)));
  const iD=find([/^date/,/^timestamp/,/^time$/,/^datetime/,/^day$/]);
  const iO=find([/^open/]), iH=find([/^high/],/52/), iL=find([/^low/],/52/);
  let iC=find(['close','close price','closing price','adj close','adj. close']); if(iC<0) iC=find([/close/],/prev|adj/); if(iC<0) iC=find([/^ltp|^last/]);
  const iV=find([/^volume/,/total traded quantity/,/^shares traded/,/no.? ?of shares/,/^vol/,/^qty/]);
  if(iD<0||iC<0) throw new Error('Could not find Date and Close columns. Headers seen: '+H.join(', '));
  const map=new Map();
  for(let i=hi+1;i<lines.length;i++){ const r=splitCSV(lines[i]); const t=parseDate(r[iD]); const c=num(r[iC]); if(!t||!isFinite(c)) continue;
    const o=iO>=0?num(r[iO]):c, h=iH>=0?num(r[iH]):Math.max(o,c), l=iL>=0?num(r[iL]):Math.min(o,c), v=iV>=0?num(r[iV]):0;
    map.set(t,{t,o:isFinite(o)?o:c,h:isFinite(h)?h:c,l:isFinite(l)?l:c,c,v:isFinite(v)?v:0}); }
  const bars=[...map.values()].sort((a,b)=>a.t<b.t?-1:1);
  if(bars.length<30) throw new Error('Only '+bars.length+' valid rows found; need at least 30 daily bars (200+ recommended).');
  return bars;
};

// ---------- indicators ----------
const I = E.ind = {};
I.sma=(a,n)=>{const o=Array(a.length).fill(null);let s=0;for(let i=0;i<a.length;i++){s+=a[i];if(i>=n)s-=a[i-n];if(i>=n-1)o[i]=s/n;}return o;};
I.ema=(a,n)=>{const o=Array(a.length).fill(null),k=2/(n+1);let p=null;for(let i=0;i<a.length;i++){if(a[i]==null)continue;if(p==null){if(i>=n-1){let s=0,ok=true;for(let j=i-n+1;j<=i;j++){if(a[j]==null){ok=false;break;}s+=a[j];}if(ok)p=s/n;}}else p=a[i]*k+p*(1-k);o[i]=p;}return o;};
I.rsi=(c,n=14)=>{const o=Array(c.length).fill(null);let g=0,l=0;for(let i=1;i<c.length;i++){const d=c[i]-c[i-1],up=Math.max(d,0),dn=Math.max(-d,0);if(i<=n){g+=up;l+=dn;if(i===n){g/=n;l/=n;o[i]=l===0?100:100-100/(1+g/l);}}else{g=(g*(n-1)+up)/n;l=(l*(n-1)+dn)/n;o[i]=l===0?100:100-100/(1+g/l);}}return o;};
I.tr=b=>b.map((x,i)=>i===0?x.h-x.l:Math.max(x.h-x.l,Math.abs(x.h-b[i-1].c),Math.abs(x.l-b[i-1].c)));
I.wilder=(a,n)=>{const o=Array(a.length).fill(null);let p=null;for(let i=0;i<a.length;i++){if(i<n-1)continue;if(p==null){let s=0;for(let j=i-n+1;j<=i;j++)s+=a[j];p=s/n;}else p=(p*(n-1)+a[i])/n;o[i]=p;}return o;};
I.atr=(b,n=14)=>I.wilder(I.tr(b),n);
I.macd=(c,f=12,s=26,g=9)=>{const ef=I.ema(c,f),es=I.ema(c,s);const m=c.map((_,i)=>ef[i]!=null&&es[i]!=null?ef[i]-es[i]:null);const sg=I.ema(m,g);return{macd:m,signal:sg,hist:m.map((x,i)=>x!=null&&sg[i]!=null?x-sg[i]:null)};};
I.boll=(c,n=20,k=2)=>{const m=I.sma(c,n),u=[],l=[],w=[];for(let i=0;i<c.length;i++){if(m[i]==null){u.push(null);l.push(null);w.push(null);continue;}let s=0;for(let j=i-n+1;j<=i;j++)s+=(c[j]-m[i])**2;const sd=Math.sqrt(s/n);u.push(m[i]+k*sd);l.push(m[i]-k*sd);w.push((2*k*sd)/m[i]);}return{mid:m,up:u,lo:l,width:w};};
I.supertrend=(b,n=10,mult=3)=>{const at=I.atr(b,n),line=Array(b.length).fill(null),dir=Array(b.length).fill(null);let fu=null,fl=null,d=1;for(let i=0;i<b.length;i++){if(at[i]==null)continue;const hl2=(b[i].h+b[i].l)/2,bu=hl2+mult*at[i],bl=hl2-mult*at[i];const pc=i>0?b[i-1].c:b[i].c;fu=(fu==null||bu<fu||pc>fu)?bu:fu;fl=(fl==null||bl>fl||pc<fl)?bl:fl;if(d===1&&b[i].c<fl)d=-1;else if(d===-1&&b[i].c>fu)d=1;dir[i]=d;line[i]=d===1?fl:fu;}return{line,dir};};
I.adx=(b,n=14)=>{const pdm=[0],ndm=[0];for(let i=1;i<b.length;i++){const up=b[i].h-b[i-1].h,dn=b[i-1].l-b[i].l;pdm.push(up>dn&&up>0?up:0);ndm.push(dn>up&&dn>0?dn:0);}const tr=I.wilder(I.tr(b),n),p=I.wilder(pdm,n),m=I.wilder(ndm,n);const pdi=[],ndi=[],dx=[];for(let i=0;i<b.length;i++){if(tr[i]==null||!tr[i]){pdi.push(null);ndi.push(null);dx.push(null);continue;}const a=100*p[i]/tr[i],c=100*m[i]/tr[i];pdi.push(a);ndi.push(c);dx.push(a+c?100*Math.abs(a-c)/(a+c):0);}const first=dx.findIndex(x=>x!=null);const adx=Array(b.length).fill(null);if(first>=0){const sub=I.wilder(dx.slice(first),n);sub.forEach((x,k)=>adx[first+k]=x);}return{adx,pdi,ndi};};
I.obv=b=>{const o=[0];for(let i=1;i<b.length;i++)o.push(o[i-1]+(b[i].c>b[i-1].c?b[i].v:b[i].c<b[i-1].c?-b[i].v:0));return o;};
// highest/lowest of the prior n bars (excluding the current one), O(length) with a monotonic deque
I.hh=(a,n)=>{const o=Array(a.length).fill(null),q=[];for(let i=0;i<a.length;i++){if(i>=n)o[i]=a[q[0]];while(q.length&&a[q[q.length-1]]<=a[i])q.pop();q.push(i);while(q.length&&q[0]<=i-n)q.shift();}return o;};
I.ll=(a,n)=>{const o=Array(a.length).fill(null),q=[];for(let i=0;i<a.length;i++){if(i>=n)o[i]=a[q[0]];while(q.length&&a[q[q.length-1]]>=a[i])q.pop();q.push(i);while(q.length&&q[0]<=i-n)q.shift();}return o;};

E.computeInd = function(bars){
  const c=bars.map(b=>b.c),h=bars.map(b=>b.h),l=bars.map(b=>b.l),v=bars.map(b=>b.v);
  const o={c,h,l,v};
  o.ema10=I.ema(c,10);o.ema20=I.ema(c,20);o.ema50=I.ema(c,50);o.ema200=I.ema(c,200);o.sma5=I.sma(c,5);o.sma20=I.sma(c,20);
  o.rsi=I.rsi(c,14);o.rsi2=I.rsi(c,2);o.atr=I.atr(bars,14);o.macd=I.macd(c);o.bb=I.boll(c);o.st=I.supertrend(bars,10,3);o.adx=I.adx(bars,14);
  o.obv=I.obv(bars);o.vavg=I.sma(v,20);o.hh20=I.hh(h,20);o.ll10=I.ll(l,10);o.ll20=I.ll(l,20);o.hh252=I.hh(h,Math.min(252,bars.length-1));o.ll252=I.ll(l,Math.min(252,bars.length-1));
  o.range=bars.map(b=>b.h-b.l);
  return o;
};

// ---------- levels ----------
E.levels = function(bars,ind){
  const n=bars.length, last=bars[n-1], prev=bars[n-2]||last;
  const P=(prev.h+prev.l+prev.c)/3; // pivots for today from yesterday's bar (classic)
  const lp=(last.h+last.l+last.c)/3;
  const piv={P:lp,R1:2*lp-last.l,S1:2*lp-last.h,R2:lp+(last.h-last.l),S2:lp-(last.h-last.l)};
  const sw=[]; const from=Math.max(2,n-160);
  for(let i=from;i<n-2;i++){ const b=bars[i]; if(b.h>=Math.max(bars[i-1].h,bars[i-2].h,bars[i+1].h,bars[i+2].h)) sw.push(b.h); if(b.l<=Math.min(bars[i-1].l,bars[i-2].l,bars[i+1].l,bars[i+2].l)) sw.push(b.l); }
  sw.sort((a,b)=>a-b); const cl=[]; sw.forEach(x=>{const g=cl[cl.length-1]; if(g&&Math.abs(x-g.p)/g.p<0.015){g.p=(g.p*g.n+x)/(g.n+1);g.n++;} else cl.push({p:x,n:1});});
  const c=last.c; const res=cl.filter(z=>z.p>c*1.003).sort((a,b)=>a.p-b.p).slice(0,3).map(z=>({p:z.p,touches:z.n}));
  const sup=cl.filter(z=>z.p<c*0.997).sort((a,b)=>b.p-a.p).slice(0,3).map(z=>({p:z.p,touches:z.n}));
  const lb=Math.min(252,n); const w=bars.slice(n-lb);
  return {pivots:piv,resistance:res,support:sup,hi52:Math.max(...w.map(b=>b.h)),lo52:Math.min(...w.map(b=>b.l)),nextSessionPivotBase:P};
};

// ---------- composite signal ----------
E.score = function(sym, data, indexSym){
  const s=data[sym]; const bars=s.bars, ind=s.ind||(s.ind=E.computeInd(bars)); const i=bars.length-1, c=ind.c[i];
  const notes=[]; const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  // trend (max 30)
  let tr=0; const e20=ind.ema20[i],e50=ind.ema50[i],e200=ind.ema200[i];
  if(e20!=null){tr+= c>e20?5:-5;} if(e50!=null){tr+= c>e50?5:-5;} if(e200!=null){tr+= c>e200?6:-6;}
  if(e20!=null&&e50!=null&&e200!=null){ if(e20>e50&&e50>e200){tr+=6;notes.push('EMAs stacked bullish (20>50>200)');} else if(e20<e50&&e50<e200){tr-=6;notes.push('EMAs stacked bearish (20<50<200)');} }
  const sd=ind.st.dir[i]; if(sd!=null){tr+=sd*4;} const adx=ind.adx.adx[i];
  if(adx!=null){ if(adx>25){tr*=1.15;notes.push('ADX '+adx.toFixed(0)+': trend is strong');} else if(adx<18){tr*=0.7;notes.push('ADX '+adx.toFixed(0)+': weak/no trend — range conditions');} }
  tr=clamp(tr,-30,30);
  // momentum (25)
  let mo=0; const rsi=ind.rsi[i];
  if(rsi!=null){ if(rsi>=55&&rsi<=70)mo+=10; else if(rsi>70){mo+=4;notes.push('RSI '+rsi.toFixed(0)+' overbought — chase risk');} else if(rsi<=45&&rsi>=30)mo-=10; else if(rsi<30){mo-=4;notes.push('RSI '+rsi.toFixed(0)+' oversold — bounce possible');} }
  const hs=ind.macd.hist[i],hp=ind.macd.hist[i-1]; if(hs!=null&&hp!=null){mo+=hs>0?6:-6; mo+=hs>hp?4:-4; if(hs>0&&hp<=0)notes.push('MACD bullish crossover today'); if(hs<0&&hp>=0)notes.push('MACD bearish crossover today');}
  const roc=i>=20?(c/ind.c[i-20]-1)*100:0; mo+=clamp(roc/2,-5,5); mo=clamp(mo,-25,25);
  // volume (15)
  let vo=0; const va=ind.vavg[i]; const rv=va?bars[i].v/va:1;
  if(va){ let up=0,dn=0; for(let k=i-19;k<=i;k++){ if(k<1)continue; if(ind.c[k]>ind.c[k-1])up+=bars[k].v; else dn+=bars[k].v; } vo+=clamp(((up-dn)/(up+dn||1))*10,-8,8);
    if(rv>1.5){ vo+= ind.c[i]>ind.c[i-1]?5:-5; notes.push('Volume '+rv.toFixed(1)+'× 20-day average'); } }
  const ob=ind.obv; if(i>=20) vo+= ob[i]>ob[i-20]?2:-2; vo=clamp(vo,-15,15);
  // volatility / structure (15)
  let vs=0; const bu=ind.bb.up[i],bl=ind.bb.lo[i]; if(bu!=null){ const pos=(c-bl)/(bu-bl||1); vs+= (pos-0.5)*10; }
  const ww=ind.bb.width.slice(Math.max(0,i-120),i+1).filter(x=>x!=null); if(ww.length>30){ const pct=ww.filter(x=>x<=ind.bb.width[i]).length/ww.length; if(pct<0.15)notes.push('Bollinger squeeze — volatility contraction, breakout likely soon'); }
  const lv=E.levels(bars,ind); const fromHi=(c/lv.hi52-1)*100; if(fromHi>-3){vs+=5;notes.push('Within 3% of 52-week high');} else if(c/lv.lo52-1<0.05){vs-=5;notes.push('Near 52-week low');}
  vs=clamp(vs,-15,15);
  // relative strength (15)
  let rs=0, rsv=null; if(indexSym&&data[indexSym]&&sym!==indexSym){ const ib=data[indexSym].bars; const m=new Map(ib.map(b=>[b.t,b.c])); const lb=Math.min(63,i); const t0=bars[i-lb].t, t1=bars[i].t; if(m.has(t0)&&m.has(t1)){ const sr=c/ind.c[i-lb]-1, ir=m.get(t1)/m.get(t0)-1; rsv=(sr-ir)*100; rs=clamp(rsv/1.5,-15,15); if(rsv>8)notes.push('Outperforming index by '+rsv.toFixed(1)+'% over 3 months'); if(rsv<-8)notes.push('Underperforming index by '+(-rsv).toFixed(1)+'% over 3 months'); } }
  const total=Math.round(clamp(tr+mo+vo+vs+rs,-100,100));
  const label= total>=50?'Strong bullish':total>=20?'Bullish':total>-20?'Neutral':total>-50?'Bearish':'Strong bearish';
  const atr=ind.atr[i];
  // trade plan (long-biased for cash; short only via F&O/intraday)
  let plan=null; if(atr){
    if(total>=20){ const trig=Math.max(c, (ind.hh20[i]||c)); const entry=tick(trig*1.001); const swing=lv.support[0]?lv.support[0].p:c-2*atr; const stop=tick(Math.max(entry-2.5*atr,Math.min(entry-1.2*atr,swing*0.995))); const R=entry-stop; plan={bias:'Long',entry,stop,t1:tick(entry+2*R),t2:tick(entry+3*R),rr:2,trigger:trig>c*1.002?'Daily close above ₹'+tick(trig).toFixed(2)+' (20-day high)':'Hold above ₹'+entry.toFixed(2)+' with volume'}; }
    else if(total<=-20){ const entry=tick(Math.min(c,(ind.ll20[i]||c))*0.999); const stop=tick(entry+2*atr); const R=stop-entry; plan={bias:'Short (F&O/intraday only) or avoid',entry,stop,t1:tick(entry-2*R),t2:tick(entry-3*R),rr:2,trigger:'Break below ₹'+entry.toFixed(2)}; }
    else plan={bias:'No trade',note:'Score is neutral; wait for a clear trend or a squeeze breakout.'};
  }
  return {sym,score:total,label,parts:{trend:r2(tr),momentum:r2(mo),volume:r2(vo),structure:r2(vs),relStrength:r2(rs)},notes,plan,
    snap:{date:bars[i].t,close:c,chg:r2((c/ind.c[i-1]-1)*100),ema20:e20&&r2(e20),ema50:e50&&r2(e50),ema200:e200&&r2(e200),rsi:rsi&&r2(rsi),adx:adx&&r2(adx),atr:atr&&r2(atr),atrPct:atr&&r2(atr/c*100),macdHist:hs&&r2(hs),supertrend:sd===1?'up':'down',relVol:r2(rv),rs3m:rsv==null?null:r2(rsv),roc20:r2(roc)},levels:{pivots:Object.fromEntries(Object.entries(lv.pivots).map(([k,v])=>[k,r2(v)])),resistance:lv.resistance.map(z=>r2(z.p)),support:lv.support.map(z=>r2(z.p)),hi52:lv.hi52,lo52:lv.lo52}};
};

// ---------- strategies ----------
const cross=(a,b,i)=>a[i]!=null&&b[i]!=null&&a[i-1]!=null&&b[i-1]!=null&&a[i]>b[i]&&a[i-1]<=b[i-1];
E.STRATS = {
 ema_cross:{name:'EMA 20/50 crossover',kind:'Trend',desc:'Enter when the 20 EMA crosses above the 50 EMA; exit on the reverse cross.',entry:(x,i)=>cross(x.ema20,x.ema50,i),exit:(x,i)=>cross(x.ema50,x.ema20,i)},
 supertrend:{name:'Supertrend (10,3) flip',kind:'Trend',desc:'Enter when Supertrend turns up; exit when it turns down.',entry:(x,i)=>x.st.dir[i]===1&&x.st.dir[i-1]===-1,exit:(x,i)=>x.st.dir[i]===-1&&x.st.dir[i-1]===1},
 donchian:{name:'20-day breakout + volume',kind:'Breakout',desc:'Turtle-style: close above the prior 20-day high on volume ≥1.5× average; exit below the 10-day low.',entry:(x,i)=>x.hh20[i]!=null&&x.c[i]>x.hh20[i]&&x.vavg[i]&&x.v[i]>=1.5*x.vavg[i],exit:(x,i)=>x.ll10[i]!=null&&x.c[i]<x.ll10[i]},
 rsi2:{name:'RSI(2) pullback in uptrend',kind:'Mean reversion',desc:'Connors-style: above the 200 EMA and RSI(2) < 10; exit when price closes above the 5-day average.',entry:(x,i)=>x.ema200[i]!=null&&x.c[i]>x.ema200[i]&&x.rsi2[i]!=null&&x.rsi2[i]<10,exit:(x,i)=>x.sma5[i]!=null&&x.c[i]>x.sma5[i]},
 squeeze:{name:'Bollinger squeeze breakout',kind:'Volatility',desc:'Band width in its lowest 20% of the last 120 days, then a close above the upper band; exit below the 20-day average.',entry:(x,i)=>{if(x.bb.up[i]==null||x.c[i]<=x.bb.up[i])return false;const w=x.bb.width.slice(Math.max(0,i-120),i).filter(v=>v!=null);if(w.length<60)return false;const mn=Math.min(...x.bb.width.slice(i-5,i).filter(v=>v!=null));return w.filter(v=>v<=mn).length/w.length<=0.2;},exit:(x,i)=>x.sma20[i]!=null&&x.c[i]<x.sma20[i]},
 macd:{name:'MACD momentum in uptrend',kind:'Momentum',desc:'MACD histogram turns positive while price is above the 50 EMA; exit when the histogram turns negative.',entry:(x,i)=>x.macd.hist[i]>0&&x.macd.hist[i-1]<=0&&x.ema50[i]!=null&&x.c[i]>x.ema50[i],exit:(x,i)=>x.macd.hist[i]<0&&x.macd.hist[i-1]>=0},
 nr7:{name:'NR7 breakout',kind:'Volatility',desc:'Yesterday had the narrowest range of 7 days; enter on a close above its high; exit below the 10 EMA.',entry:(x,i)=>{if(i<8)return false;const r=x.range.slice(i-7,i);return r[6]===Math.min(...r)&&x.c[i]>x.h[i-1];},exit:(x,i)=>x.ema10[i]!=null&&x.c[i]<x.ema10[i]},
 high52:{name:'52-week high momentum',kind:'Momentum',desc:'Close at a new 52-week high with above-average volume; exit on a close below the 50 EMA.',entry:(x,i)=>x.hh252[i]!=null&&x.c[i]>x.hh252[i]&&x.vavg[i]&&x.v[i]>x.vavg[i],exit:(x,i)=>x.ema50[i]!=null&&x.c[i]<x.ema50[i]}
};
E.SCREENS = {
 score_bull:{name:'Top composite score (≥ 40)',test:(s)=>s.score>=40},
 score_bear:{name:'Weakest composite score (≤ -40)',test:(s)=>s.score<=-40},
 vol_shock:{name:'Volume shockers (≥ 2.5× average)',test:(s)=>s.snap.relVol>=2.5},
 oversold_up:{name:'Oversold in an uptrend (RSI < 35, above 200 EMA)',test:(s)=>s.snap.rsi<35&&s.snap.ema200&&s.snap.close>s.snap.ema200},
 near_high:{name:'Within 3% of 52-week high',test:(s)=>s.snap.close>=s.levels.hi52*0.97}
};
E.scan = function(data, key, lookback=3, indexSym){
  const out=[];
  for(const sym of Object.keys(data)){ const s=data[sym]; if(s.isIndex) continue; const ind=s.ind||(s.ind=E.computeInd(s.bars)); const sc=E.score(sym,data,indexSym);
    if(E.STRATS[key]){ const n=s.bars.length; for(let i=n-1;i>=Math.max(1,n-lookback);i--){ if(E.STRATS[key].entry(ind,i)){ out.push({sym,date:s.bars[i].t,barsAgo:n-1-i,close:ind.c[n-1],score:sc.score,label:sc.label,sc}); break; } } }
    else if(E.SCREENS[key]&&E.SCREENS[key].test(sc)) out.push({sym,date:s.bars[s.bars.length-1].t,barsAgo:0,close:sc.snap.close,score:sc.score,label:sc.label,sc});
  }
  return out.sort((a,b)=>b.score-a.score);
};
E.breadth = function(data, indexSym){
  let n=0,a50=0,a200=0,adv=0,dec=0; const rows=[];
  for(const sym of Object.keys(data)){ const s=data[sym]; if(s.isIndex) continue; const x=s.ind||(s.ind=E.computeInd(s.bars)); const i=s.bars.length-1; n++;
    if(x.ema50[i]!=null&&x.c[i]>x.ema50[i])a50++; if(x.ema200[i]!=null&&x.c[i]>x.ema200[i])a200++; if(x.c[i]>x.c[i-1])adv++; else if(x.c[i]<x.c[i-1])dec++; }
  let regime=null; if(indexSym&&data[indexSym]){ const sc=E.score(indexSym,data,null); const s=sc.snap; regime={score:sc.score,label: s.close>s.ema200&&s.ema50>s.ema200?(s.adx>20?'Trending up':'Up, but choppy'):s.close<s.ema200&&s.ema50<s.ema200?(s.adx>20?'Trending down':'Down, but choppy'):'Range / transition',snap:s}; }
  return {count:n,pctAbove50:n?Math.round(a50/n*100):0,pctAbove200:n?Math.round(a200/n*100):0,advances:adv,declines:dec,regime};
};

// ---------- Indian cost model (equity cash) ----------
E.DEFAULT_COSTS = {brokDeliveryFlat:0, brokIntradayFlat:20, brokIntradayPct:0.03, sttDelivery:0.1, sttIntradaySell:0.025, exch:0.00297, sebi:0.0001, stampDelivery:0.015, stampIntraday:0.003, gst:18, dpCharge:15.93};
E.charges = function(buyVal,sellVal,mode,c=E.DEFAULT_COSTS){
  const intr=mode==='intraday';
  const brok = intr ? Math.min(c.brokIntradayFlat,buyVal*c.brokIntradayPct/100)+Math.min(c.brokIntradayFlat,sellVal*c.brokIntradayPct/100) : 2*c.brokDeliveryFlat*(buyVal>0&&sellVal>0?1:0.5);
  const stt = intr ? sellVal*c.sttIntradaySell/100 : (buyVal+sellVal)*c.sttDelivery/100;
  const exch=(buyVal+sellVal)*c.exch/100, sebi=(buyVal+sellVal)*c.sebi/100;
  const stamp=buyVal*(intr?c.stampIntraday:c.stampDelivery)/100;
  const gst=(brok+exch+sebi)*c.gst/100; const dp=(!intr&&sellVal>0)?c.dpCharge:0;
  const total=brok+stt+exch+sebi+stamp+gst+dp;
  return {brokerage:r2(brok),stt:r2(stt),exchange:r2(exch),sebi:r2(sebi),stamp:r2(stamp),gst:r2(gst),dp:r2(dp),total:r2(total)};
};

// ---------- backtest ----------
E.backtest = function(bars, stratKey, opt={}){
  const o=Object.assign({capital:500000,riskPct:1,atrStop:2,targetR:0,mode:'delivery',slip:0.05,maxHold:0,costs:E.DEFAULT_COSTS},opt);
  const st=E.STRATS[stratKey]; const x=E.computeInd(bars); const n=bars.length; const start=Math.min(200,Math.floor(n/3));
  let cash=o.capital, pos=null; const trades=[], eq=[];
  for(let i=start;i<n;i++){
    const b=bars[i];
    if(pos){ let exitPx=null, why='';
      if(b.l<=pos.stop){exitPx=Math.min(b.o,pos.stop);why='Stop';}
      else if(pos.target&&b.h>=pos.target){exitPx=Math.max(b.o,pos.target);why='Target';}
      else if(pos.exitNext){exitPx=b.o;why='Signal';}
      else if(o.maxHold&&i-pos.i>=o.maxHold){exitPx=b.o;why='Time';}
      if(exitPx!=null){ exitPx*=1-o.slip/100; const sv=exitPx*pos.q; const ch=E.charges(pos.bv,sv,o.mode,o.costs).total; cash+=sv-ch+0; const pnl=sv-pos.bv-ch-pos.ch0;
        trades.push({entryDate:pos.t,exitDate:b.t,entry:r2(pos.px),exit:r2(exitPx),qty:pos.q,pnl:r2(pnl),r:r2(pnl/(pos.risk*pos.q)),bars:i-pos.i,why}); pos=null; }
      else if(st.exit(x,i)) pos.exitNext=true;
    }
    if(!pos && i<n-1 && st.entry(x,i) && x.atr[i]){
      const nb=bars[i+1]; const px=nb.o*(1+o.slip/100); const stop=px-o.atrStop*x.atr[i]; const risk=px-stop;
      const equityNow=cash; let q=Math.floor(equityNow*o.riskPct/100/risk); q=Math.min(q,Math.floor(cash*0.98/px));
      if(q>0){ const bv=q*px; const ch0=0; cash-=bv; pos={t:nb.t,i:i+1,px,q,stop,risk,bv,ch0,target:o.targetR?px+o.targetR*risk:0,exitNext:false}; }
    }
    eq.push({t:b.t,v:cash+(pos?pos.q*b.c:0)});
  }
  if(pos){ const b=bars[n-1]; const sv=b.c*pos.q; const ch=E.charges(pos.bv,sv,o.mode,o.costs).total; const pnl=sv-pos.bv-ch; trades.push({entryDate:pos.t,exitDate:b.t+' (open)',entry:r2(pos.px),exit:r2(b.c),qty:pos.q,pnl:r2(pnl),r:r2(pnl/(pos.risk*pos.q)),bars:n-1-pos.i,why:'Open'}); }
  // metrics
  const fin=eq.length?eq[eq.length-1].v:o.capital; const yrs=Math.max(eq.length/252,1/252);
  let peak=-Infinity,mdd=0; eq.forEach(p=>{peak=Math.max(peak,p.v);mdd=Math.min(mdd,p.v/peak-1);});
  const rets=eq.slice(1).map((p,k)=>p.v/eq[k].v-1); const mean=rets.reduce((a,b)=>a+b,0)/(rets.length||1); const sd=Math.sqrt(rets.reduce((a,b)=>a+(b-mean)**2,0)/(rets.length||1));
  const rf=0.065/252; const sharpe=sd?((mean-rf)/sd)*Math.sqrt(252):0;
  const wins=trades.filter(t=>t.pnl>0), losses=trades.filter(t=>t.pnl<=0); const gw=wins.reduce((a,t)=>a+t.pnl,0), gl=-losses.reduce((a,t)=>a+t.pnl,0);
  const bh = bars[n-1].c/bars[start].c-1;
  const inMkt=trades.reduce((a,t)=>a+t.bars,0);
  return {strategy:st.name,trades,equity:eq,metrics:{startDate:bars[start].t,endDate:bars[n-1].t,finalEquity:r2(fin),totalReturnPct:r2((fin/o.capital-1)*100),cagrPct:r2((Math.pow(fin/o.capital,1/yrs)-1)*100),maxDrawdownPct:r2(mdd*100),sharpe:r2(sharpe),trades:trades.length,winRatePct:trades.length?r2(wins.length/trades.length*100):0,profitFactor:gl?r2(gw/gl):(gw?99:0),avgWin:wins.length?r2(gw/wins.length):0,avgLoss:losses.length?r2(-gl/losses.length):0,expectancyR:trades.length?r2(trades.reduce((a,t)=>a+t.r,0)/trades.length):0,exposurePct:r2(inMkt/eq.length*100),buyHoldPct:r2(bh*100)}};
};

// ---------- options (Black-Scholes) ----------
const erf=x=>{const s=Math.sign(x);x=Math.abs(x);const t=1/(1+0.3275911*x);const y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x);return s*y;};
const N=x=>0.5*(1+erf(x/Math.SQRT2)), n=x=>Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
E.bs = function(type,S,K,Tdays,ivPct,rPct=6.5,qPct=0){
  const T=Math.max(Tdays,0.0001)/365, v=ivPct/100, r=rPct/100, q=qPct/100;
  const d1=(Math.log(S/K)+(r-q+v*v/2)*T)/(v*Math.sqrt(T)), d2=d1-v*Math.sqrt(T);
  const call=type==='CE';
  const price= call? S*Math.exp(-q*T)*N(d1)-K*Math.exp(-r*T)*N(d2) : K*Math.exp(-r*T)*N(-d2)-S*Math.exp(-q*T)*N(-d1);
  const delta= call? Math.exp(-q*T)*N(d1) : Math.exp(-q*T)*(N(d1)-1);
  const gamma= Math.exp(-q*T)*n(d1)/(S*v*Math.sqrt(T));
  const vega= S*Math.exp(-q*T)*n(d1)*Math.sqrt(T)/100;
  const theta=(call? -S*n(d1)*v*Math.exp(-q*T)/(2*Math.sqrt(T)) - r*K*Math.exp(-r*T)*N(d2) + q*S*Math.exp(-q*T)*N(d1) : -S*n(d1)*v*Math.exp(-q*T)/(2*Math.sqrt(T)) + r*K*Math.exp(-r*T)*N(-d2) - q*S*Math.exp(-q*T)*N(-d1))/365;
  const rho=(call? K*T*Math.exp(-r*T)*N(d2) : -K*T*Math.exp(-r*T)*N(-d2))/100;
  return {price,delta,gamma,vega,theta,rho,probITM:call?N(d2):N(-d2)};
};
E.iv = function(type,S,K,Tdays,premium,rPct=6.5){ let lo=0.5,hi=300; for(let k=0;k<80;k++){const m=(lo+hi)/2; if(E.bs(type,S,K,Tdays,m,rPct).price>premium)hi=m; else lo=m;} const v=(lo+hi)/2; return (v>299||v<0.6)?null:v; };
E.payoff = function(legs, lot, S){ // legs: {type:'CE'|'PE'|'FUT', side:1|-1, K, prem, lots}
  const ks=legs.filter(L=>L.type!=='FUT').map(L=>L.K); const mn=Math.min(S,...ks), mx=Math.max(S,...ks); const span=Math.max(S*0.06,mx-mn); const lo=Math.max(0.01,mn-span*0.7), hi=mx+span*0.7, pts=[]; for(let k=0;k<=160;k++){ const p=lo+(hi-lo)*k/160; let v=0; legs.forEach(L=>{ const intr= L.type==='CE'?Math.max(p-L.K,0): L.type==='PE'?Math.max(L.K-p,0): p-L.prem; const unit= L.type==='FUT'? intr : intr-L.prem; v+=L.side*unit*L.lots*lot; }); pts.push([p,v]); }
  const vals=pts.map(q=>q[1]); const be=[]; for(let k=1;k<pts.length;k++){ if((pts[k-1][1]<0)!==(pts[k][1]<0)){ const a=pts[k-1],b=pts[k]; be.push(a[0]+(0-a[1])*(b[0]-a[0])/(b[1]-a[1])); } }
  const tailUp=vals[vals.length-1]-vals[vals.length-2], tailDn=vals[0]-vals[1];
  return {pts,maxProfit: tailUp>1e-6||tailDn>1e-6?Infinity:Math.max(...vals), maxLoss: tailUp<-1e-6||tailDn<-1e-6?-Infinity:Math.min(...vals), breakevens:be};
};
})(DD);
/* ====== DalalDesk F&O engine: NSE data adapter, OI build-up, futures ideas, options ideas ====== */
(function(E){
const r2=E.r2, tick=E.tick;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const dayDiff=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/864e5);
E.BUILDUP={LB:'Long build-up',SB:'Short build-up',SC:'Short covering',LU:'Long unwinding'};
E.buildupOf=(dp,doi)=>dp>=0&&doi>=0?'LB':dp<0&&doi>=0?'SB':dp>=0?'SC':'LU';
const INDEX_LOTS_NOTE='Lot sizes come from the latest NSE F&O bhavcopy.';

// ---------- market.json (from the GitHub fetcher) -> page data ----------
E.fromMarket=function(m){
  const data={};
  for(const [k,s] of Object.entries(m.series||{})){
    const bars=(s.bars||[]).map(b=>({t:b[0],o:b[1],h:b[2],l:b[3],c:b[4],v:b[5]||0}));
    if(bars.length<2&&!(s.fut||[]).length) continue;
    const isIdx=s.kind!=='stock';
    data[k]={sym:k,name:k.startsWith('SECT:')?'Nifty '+k.slice(5):k,sector:'',kind:s.kind,bars,fut:s.fut||[],opt:s.opt||null,ivHist:s.ivHist||[],demo:false,isIndex:isIdx};
  }
  return {data,indexSym:data[m.benchmark||'NIFTY']?(m.benchmark||'NIFTY'):null,futMeta:m.futMeta||{},chains:m.chains||{},ban:m.ban||[],events:m.events||null,flows:m.flows||null,participantOI:m.participantOI||null,holidays:m.holidays||null,macro:m.macro||null,asOf:m.asOf,generated:m.generated,source:m.source};
};

// ---------- realised volatility ----------
E.hv=function(bars,n=20){ if(bars.length<n+1) return null; const r=[]; for(let i=bars.length-n;i<bars.length;i++) r.push(Math.log(bars[i].c/bars[i-1].c)); const m=r.reduce((a,b)=>a+b,0)/n; return Math.sqrt(r.reduce((a,b)=>a+(b-m)**2,0)/(n-1))*Math.sqrt(252)*100; };
E.pctRank=function(arr,x){ const a=arr.filter(v=>v!=null&&isFinite(v)); if(a.length<20||x==null) return null; return Math.round(a.filter(v=>v<=x).length/a.length*100); };

// ---------- futures snapshot: [t,o,h,l,c,settle,oiNear,chgNear,vol,expiry,oiTotal,chgTotal,und] ----------
E.futInfo=function(s,meta){
  const f=s.fut; if(!f||f.length<2) return null;
  const L=f[f.length-1], n=f.length;
  const spotMap=new Map(s.bars.map(b=>[b.t,b.c]));
  const px=row=>spotMap.get(row[0])||row[12]||row[4];
  const dpAt=i=>{ if(i<1) return 0; const a=px(f[i-1]),b=px(f[i]); return a?(b/a-1)*100:0; };
  const doiAt=i=>{ const tot=f[i][10], ch=f[i][11]; const base=tot-ch; return base>0?ch/base*100:0; };
  const codes=[]; for(let i=Math.max(1,n-5);i<n;i++) codes.push({t:f[i][0],code:E.buildupOf(dpAt(i),doiAt(i)),dp:r2(dpAt(i)),doi:r2(doiAt(i))});
  const k5=Math.max(0,n-6);
  const oi5=f[k5][10]?(L[10]/f[k5][10]-1)*100:0, p5=px(f[k5])?(px(L)/px(f[k5])-1)*100:0;
  const spot=spotMap.get(L[0])||L[12]||L[4];
  const dte=Math.max(0,dayDiff(L[0],L[9]));
  const basis=spot?(L[4]/spot-1)*100:0;
  const vols=f.slice(-10).map(r=>r[8]); const avgVol=vols.reduce((a,b)=>a+b,0)/vols.length;
  return {date:L[0],open:L[1],high:L[2],low:L[3],close:L[4],settle:L[5],expiry:L[9],dte,nextExpiry:meta&&meta.nextExpiry||null,lot:meta&&meta.lot||null,
    oi:L[10],oiChg:L[11],oiChgPct:r2(doiAt(n-1)),priceChgPct:r2(dpAt(n-1)),buildup:codes[codes.length-1].code,history:codes,
    oiChg5Pct:r2(oi5),priceChg5Pct:r2(p5),basisPct:r2(basis),basisAnnPct:r2(basis*365/Math.max(dte,1)),rolloverPct:L[10]?r2((1-L[6]/L[10])*100):null,
    volume:L[8],avgVolume:Math.round(avgVol),spot:r2(spot)};
};

// ---------- OI table across the whole F&O universe ----------
E.oiTable=function(data,ctx){
  const out=[];
  for(const sym of Object.keys(data)){ const s=data[sym]; if(!s.fut||s.fut.length<2||s.bars.length<30||!(s.kind==='stock'||s.kind==='index')) continue;
    const fi=E.futInfo(s,(ctx.futMeta||{})[sym]); if(!fi) continue; const sc=E.score(sym,data,ctx.indexSym);
    out.push({sym,kind:s.kind,score:sc.score,label:sc.label,banned:(ctx.ban||[]).includes(sym),...fi}); }
  return out;
};

// ---------- futures trade ideas (long AND short) ----------
// Stricter rules: fresh OI build-up, not overbought/oversold, relative strength, regime, liquidity, no results day ahead.
E.IDEA_RULES={minScore:45,maxIdeas:5,rsiMaxLong:72,rsiMinShort:28,minTurnoverCr:150,eventDays:7,maxMarginPct:25,liqPct:1};
E.ENGINE_VERSION='2026-12-05.2';
const fmtL=x=>'₹'+Math.round(x).toLocaleString('en-IN');
function upcomingEvent(events,sym,asOf,days){
  const ev=events&&events.bySymbol&&events.bySymbol[sym]; if(!ev) return null;
  return ev.filter(e=>e.date>asOf&&dayDiff(asOf,e.date)<=days).sort((x,y)=>x.date<y.date?-1:1)[0]||null;
}
E.futuresIdeas=function(data,ctx){
  const R0=Object.assign({},E.IDEA_RULES,ctx&&ctx.rules);
  const o=Object.assign({capital:500000,riskPct:1,maxMarginPct:R0.maxMarginPct},ctx);
  const br=E.breadth(data,o.indexSym); const reg=br.regime;
  const regDir=reg?(/^Trending up/i.test(reg.label)?1:/^Trending down/i.test(reg.label)?-1:0):0;
  const budget=o.capital*o.riskPct/100;
  const ideas=[], watch=[], skipped=[];
  for(const sym of Object.keys(data)){
    const s=data[sym]; if(!s.fut||s.fut.length<3||s.bars.length<60||!(s.kind==='stock'||s.kind==='index')) continue;
    const meta=(o.futMeta||{})[sym]||{}; const fi=E.futInfo(s,meta); if(!fi) continue;
    const sc=E.score(sym,data,s.kind==='stock'?o.indexSym:null);
    let oiPts={LB:12,SC:6,SB:-12,LU:-6}[fi.buildup];
    if(fi.priceChg5Pct>0&&fi.oiChg5Pct>5) oiPts+=8; else if(fi.priceChg5Pct<0&&fi.oiChg5Pct>5) oiPts-=8;
    else if(fi.priceChg5Pct>0&&fi.oiChg5Pct<-5) oiPts+=3; else if(fi.priceChg5Pct<0&&fi.oiChg5Pct<-5) oiPts-=3;
    oiPts=clamp(oiPts,-20,20);
    const fscore=Math.round(clamp(sc.score*0.8+oiPts,-100,100));
    const dir=fscore>=R0.minScore&&sc.parts.trend>0?1:fscore<=-R0.minScore&&sc.parts.trend<0?-1:0;
    if(!dir) continue;
    const bias=dir>0?'Long':'Short';
    // --- quality gates (each failure goes to the watchlist with a reason)
    const fails=[];
    const freshOI=dir>0?(fi.buildup==='LB'||(fi.buildup==='SC'&&fi.oiChg5Pct>3)):(fi.buildup==='SB'||(fi.buildup==='LU'&&fi.oiChg5Pct>3));
    if(!freshOI) fails.push('No fresh '+(dir>0?'long':'short')+' build-up ('+E.BUILDUP[fi.buildup].toLowerCase()+' today)');
    const rsi=sc.snap.rsi;
    if(dir>0&&rsi>R0.rsiMaxLong) fails.push('RSI '+Math.round(rsi)+' overbought — wait for a pullback');
    if(dir<0&&rsi<R0.rsiMinShort) fails.push('RSI '+Math.round(rsi)+' oversold — bounce risk');
    if(s.kind==='stock'&&sc.snap.rs3m!=null&&(dir>0?sc.snap.rs3m<=0:sc.snap.rs3m>=0)) fails.push('Relative strength vs NIFTY is '+(dir>0?'weak':'strong')+' ('+(sc.snap.rs3m>0?'+':'')+sc.snap.rs3m+'% in 3 months)');
    if(s.kind==='stock'&&regDir!==0&&regDir!==dir) fails.push('Against the market regime ('+reg.label+')');
    const lot=meta.lot||fi.lot||null;
    const turnoverCr=lot?fi.avgVolume*lot*fi.close/1e7:null;
    if(turnoverCr!=null&&turnoverCr<R0.minTurnoverCr) fails.push('Thin futures market (avg ₹'+Math.round(turnoverCr)+' Cr a day)');
    const ev=upcomingEvent(o.events,sym,fi.date,R0.eventDays);
    if(ev) fails.push(ev.type+' on '+ev.date+' — don’t hold futures through it');
    const banned=(o.ban||[]).includes(sym);
    if(banned){ skipped.push({sym,bias,reason:'In F&O ban period: no fresh positions allowed'}); continue; }
    // --- levels
    const idx=s.ind||(s.ind=E.computeInd(s.bars)); const i=s.bars.length-1; const atrS=idx.atr[i]; if(!atrS) continue;
    const ratio=fi.close/(fi.spot||fi.close); const atr=atrS*ratio;
    const lv=sc.levels; const basisPts=fi.close-(fi.spot||fi.close);
    let entry,stop,trigger;
    if(dir>0){ entry=tick(Math.max(fi.high,fi.close)*1.0005); const swing=lv.support[0]!=null?lv.support[0]+basisPts:entry-2*atr; stop=tick(Math.max(entry-2.5*atr,Math.min(entry-1.0*atr,swing*0.997))); trigger='Buy above ₹'+entry.toFixed(2)+' (above the last session’s futures high)'; }
    else { entry=tick(Math.min(fi.low,fi.close)*0.9995); const swing=lv.resistance[0]!=null?lv.resistance[0]+basisPts:entry+2*atr; stop=tick(Math.min(entry+2.5*atr,Math.max(entry+1.0*atr,swing*1.003))); trigger='Sell below ₹'+entry.toFixed(2)+' (below the last session’s futures low)'; }
    const Rp=Math.abs(entry-stop); const t1=tick(entry+dir*2*Rp), t2=tick(entry+dir*3*Rp);
    // --- sizing: the smallest of risk, margin and liquidity limits
    const riskLot=lot?Rp*lot:null; const marginLot=lot?entry*lot*(s.kind==='index'?0.12:0.2):null;
    const caps={};
    if(riskLot) caps.risk=Math.floor(budget/riskLot);
    if(marginLot) caps.margin=Math.floor(o.capital*o.maxMarginPct/100/marginLot);
    if(fi.avgVolume) caps.liquidity=Math.floor(fi.avgVolume*R0.liqPct/100);
    const capKeys=Object.keys(caps); const lots=capKeys.length?Math.max(0,Math.min(...capKeys.map(k=>caps[k]))):0;
    const boundBy=capKeys.length?capKeys.reduce((a,k)=>caps[k]<caps[a]?k:a,capKeys[0]):null;
    const conf=Math.abs(fscore)>=60&&sc.snap.adx>=20?'High':'Medium';
    const why=[];
    why.push(E.BUILDUP[fi.buildup]+' today (price '+(fi.priceChgPct>0?'+':'')+fi.priceChgPct+'%, OI '+(fi.oiChgPct>0?'+':'')+fi.oiChgPct+'%)');
    why.push('5-day: price '+(fi.priceChg5Pct>0?'+':'')+fi.priceChg5Pct+'%, OI '+(fi.oiChg5Pct>0?'+':'')+fi.oiChg5Pct+'%');
    why.push('Technical score '+sc.score+' ('+sc.label+'), ADX '+(sc.snap.adx==null?'—':Math.round(sc.snap.adx))+', RSI '+(rsi==null?'—':Math.round(rsi)));
    if(s.kind==='stock'&&sc.snap.rs3m!=null) why.push('Relative strength vs NIFTY: '+(sc.snap.rs3m>0?'+':'')+sc.snap.rs3m+'% over 3 months');
    if(turnoverCr!=null) why.push('Futures turnover ~₹'+Math.round(turnoverCr).toLocaleString('en-IN')+' Cr a day');
    const risks=[];
    if(fi.dte<=3) risks.push('Near-month expires in '+fi.dte+' day'+(fi.dte===1?'':'s')+(fi.nextExpiry||meta.nextExpiry?' — trade the '+(fi.nextExpiry||meta.nextExpiry)+' contract':''));
    if(lots<1&&riskLot) risks.push('One lot risks '+fmtL(riskLot)+', above your '+fmtL(budget)+' budget — skip or use an options spread');
    else if(boundBy&&boundBy!=='risk') risks.push('Size limited by '+(boundBy==='margin'?'margin ('+o.maxMarginPct+'% of capital per trade)':'liquidity ('+R0.liqPct+'% of average futures volume)')+', not by your risk budget');
    if(fi.avgVolume&&fi.volume<fi.avgVolume*0.5) risks.push('Thin futures volume today');
    const rec={sym,kind:s.kind,bias,futScore:fscore,techScore:sc.score,confidence:conf,
      contract:(fi.dte<=3&&(fi.nextExpiry||meta.nextExpiry))?(fi.nextExpiry||meta.nextExpiry):fi.expiry,dte:fi.dte,trigger,entry,stop,t1,t2,rr:2,
      lot,lots,lotCaps:caps,boundBy,riskPerLot:riskLot&&r2(riskLot),riskTotal:riskLot&&lots?r2(riskLot*lots):0,notionalPerLot:lot?Math.round(entry*lot):null,
      marginEstPerLot:marginLot?Math.round(marginLot):null,marginTotal:marginLot&&lots?Math.round(marginLot*lots):0,turnoverCr:turnoverCr&&Math.round(turnoverCr),
      buildup:fi.buildup,oiChgPct:fi.oiChgPct,oiChg5Pct:fi.oiChg5Pct,basisPct:fi.basisPct,basisPts:r2(basisPts),rolloverPct:fi.rolloverPct,rsi:rsi&&r2(rsi),rs3m:sc.snap.rs3m,
      why,risks,futClose:fi.close,spotClose:fi.spot,asOf:fi.date,event:ev||null};
    if(fails.length){ rec.waitingFor=fails; watch.push(rec); } else ideas.push(rec);
  }
  const rank={High:2,Medium:1};
  const order=(a,b)=>(rank[b.confidence]-rank[a.confidence])||(Math.abs(b.futScore)-Math.abs(a.futScore));
  ideas.sort(order); watch.sort((a,b)=>a.waitingFor.length-b.waitingFor.length||Math.abs(b.futScore)-Math.abs(a.futScore));
  return {regime:reg&&reg.label,breadth:{pctAbove50:br.pctAbove50,pctAbove200:br.pctAbove200,advances:br.advances,declines:br.declines,count:br.count},
    rules:R0,budget,ideas:ideas.slice(0,R0.maxIdeas),more:Math.max(0,ideas.length-R0.maxIdeas),watchlist:watch.slice(0,6),watchCount:watch.length,skipped};
};

// ---------- track record: every idea, scored on what happened next ----------
// Levels are converted to the cash price using the basis at the time of the idea, so contract rolls do not distort results.
E.TRACK={triggerDays:3,maxHoldDays:10};
E.ideaRecord=function(x,live){
  const b=x.basisPts||0;
  return {id:x.asOf+':'+x.sym+':'+x.bias,date:x.asOf,sym:x.sym,kind:x.kind,bias:x.bias,confidence:x.confidence,futScore:x.futScore,buildup:x.buildup,
    contract:x.contract,entry:x.entry,stop:x.stop,t1:x.t1,lot:x.lot,lots:x.lots,riskPerLot:x.riskPerLot,
    sEntry:r2(x.entry-b),sStop:r2(x.stop-b),sT1:r2(x.t1-b),live:!!live,status:'Pending',engine:E.ENGINE_VERSION};
};
E.evaluateIdea=function(rec,bars){
  const d=rec.bias==='Long'?1:-1; const k0=bars.findIndex(b=>b.t>rec.date); const out=Object.assign({},rec);
  delete out.fill; delete out.exitDate; delete out.exitPrice; delete out.r;
  out.status='Pending';
  if(k0<0) return out;
  const risk=Math.abs(rec.sEntry-rec.sStop); if(!(risk>0)) { out.status='Invalid'; return out; }
  let fillK=-1, fill=null;
  for(let k=k0;k<bars.length&&k<k0+E.TRACK.triggerDays;k++){ const b=bars[k];
    if(d>0?b.h>=rec.sEntry:b.l<=rec.sEntry){ fillK=k; fill=d>0?Math.max(b.o,rec.sEntry):Math.min(b.o,rec.sEntry); break; } }
  if(fillK<0){ out.status=bars.length-k0>=E.TRACK.triggerDays?'Not triggered':'Pending'; return out; }
  out.fill=r2(fill); out.fillDate=bars[fillK].t; out.status='Open';
  for(let k=fillK;k<bars.length;k++){ const b=bars[k];
    const hitStop=d>0?b.l<=rec.sStop:b.h>=rec.sStop, hitT=d>0?b.h>=rec.sT1:b.l<=rec.sT1;
    if(hitStop){ const px=k>fillK&&(d>0?b.o<rec.sStop:b.o>rec.sStop)?b.o:rec.sStop; out.status='Stopped'; out.exitDate=b.t; out.exitPrice=r2(px); out.r=r2((px-fill)*d/risk); return out; }
    if(hitT){ const px=k>fillK&&(d>0?b.o>rec.sT1:b.o<rec.sT1)?b.o:rec.sT1; out.status='Target hit'; out.exitDate=b.t; out.exitPrice=r2(px); out.r=r2((px-fill)*d/risk); return out; }
    if(k-fillK+1>=E.TRACK.maxHoldDays){ out.status='Time exit'; out.exitDate=b.t; out.exitPrice=r2(b.c); out.r=r2((b.c-fill)*d/risk); return out; }
  }
  const last=bars[bars.length-1]; out.openR=r2((last.c-fill)*d/risk); return out;
};
E.trackStats=function(recs){
  const closed=recs.filter(r=>r.r!=null); const wins=closed.filter(r=>r.r>0), losses=closed.filter(r=>r.r<=0);
  const gw=wins.reduce((a,r)=>a+r.r,0), gl=-losses.reduce((a,r)=>a+r.r,0);
  return {ideas:recs.length,triggered:recs.filter(r=>r.fill!=null).length,notTriggered:recs.filter(r=>r.status==='Not triggered').length,open:recs.filter(r=>r.status==='Open').length,
    closed:closed.length,targets:closed.filter(r=>r.status==='Target hit').length,stops:closed.filter(r=>r.status==='Stopped').length,timeExits:closed.filter(r=>r.status==='Time exit').length,
    winRatePct:closed.length?r2(wins.length/closed.length*100):null,avgR:closed.length?r2(closed.reduce((a,r)=>a+r.r,0)/closed.length):null,
    totalR:r2(closed.reduce((a,r)=>a+r.r,0)),profitFactor:gl?r2(gw/gl):(gw?99:null),bestR:closed.length?Math.max(...closed.map(r=>r.r)):null,worstR:closed.length?Math.min(...closed.map(r=>r.r)):null};
};
E.trackSummary=function(recs){
  const by=(f)=>{ const g={}; recs.forEach(r=>{ const k=f(r); (g[k]=g[k]||[]).push(r); }); return Object.fromEntries(Object.entries(g).map(([k,v])=>[k,E.trackStats(v)])); };
  return {all:E.trackStats(recs),live:E.trackStats(recs.filter(r=>r.live)),simulated:E.trackStats(recs.filter(r=>!r.live)),
    byBias:by(r=>r.bias),byConfidence:by(r=>r.confidence),byBuildup:by(r=>E.BUILDUP[r.buildup]||r.buildup),byKind:by(r=>r.kind==='index'?'Index futures':'Stock futures'),
    firstDate:recs.length?recs.map(r=>r.date).sort()[0]:null,lastDate:recs.length?recs.map(r=>r.date).sort().pop():null};
};
// cut every series back to a past date (no look-ahead), for replaying the engine
E.sliceData=function(data,date){
  const out={};
  for(const [k,s] of Object.entries(data)){
    let n=s.bars.length; while(n>0&&s.bars[n-1].t>date) n--;
    let m=(s.fut||[]).length; while(m>0&&s.fut[m-1][0]>date) m--;
    out[k]=Object.assign({},s,{bars:s.bars.slice(0,n),fut:(s.fut||[]).slice(0,m),opt:null,ind:null});
  }
  return out;
};
// replay the idea engine over past sessions; returns idea records evaluated against what came after
E.replayIdeas=function(data,ctx,dates){
  const recs=[];
  for(const d of dates){
    const sl=E.sliceData(data,d);
    const fi=E.futuresIdeas(sl,Object.assign({},ctx,{ban:[],events:null}));
    fi.ideas.forEach(x=>{ if(x.asOf===d) recs.push(E.ideaRecord(x,false)); });
  }
  return recs.map(r=>E.evaluateIdea(r,data[r.sym].bars));
};

// ---------- institutional flows and positioning ----------
// flows rows: [date, fiiNet, diiNet, fiiBuy, fiiSell, diiBuy, diiSell] in ₹ crore; participantOI rows: [date, {FII:{fiL,fiS,...},DII,Pro,Client}]
E.flowContext=function(flows,poi){
  const out={};
  if(flows&&flows.length){ const L=flows[flows.length-1]; const sum=(n,i)=>r2(flows.slice(-n).reduce((a,r)=>a+(r[i]||0),0));
    out.cash={date:L[0],fiiNet:L[1],diiNet:L[2],fii5d:sum(5,1),dii5d:sum(5,2),fii20d:sum(20,1),dii20d:sum(20,2),days:flows.length,history:flows.slice(-30).map(r=>[r[0],r[1],r[2]])}; }
  if(poi&&poi.length){
    const pct=(o,a,b)=>o&&(o[a]+o[b])?r2(o[a]/(o[a]+o[b])*100):null;
    const series=poi.map(([d,p])=>[d,pct(p.FII,'fiL','fiS'),pct(p.Client,'fiL','fiS'),pct(p.Pro,'fiL','fiS')]);
    const L=poi[poi.length-1][1], P5=poi.length>5?poi[poi.length-6][1]:null;
    const f=L.FII||{}; const netIdx=(f.fiL||0)-(f.fiS||0), netStk=(f.fsL||0)-(f.fsS||0);
    const longPct=series[series.length-1][1]; const hist=series.map(x=>x[1]).filter(x=>x!=null);
    out.positioning={date:poi[poi.length-1][0],fiiIndexFutLongPct:longPct,fiiIndexFutLongPct5dAgo:P5?pct(P5.FII,'fiL','fiS'):null,
      fiiIndexFutNet:netIdx,fiiStockFutNet:netStk,clientIndexFutLongPct:series[series.length-1][2],proIndexFutLongPct:series[series.length-1][3],
      fiiLongPctRank:E.pctRank(hist,longPct),
      fiiIndexOptions:{callLong:f.ciL,callShort:f.ciS,putLong:f.piL,putShort:f.piS},
      reading:longPct==null?null:longPct<25?'FIIs heavily short index futures — bearish positioning, but crowded shorts can squeeze':longPct<40?'FIIs net short index futures':longPct<=60?'FIIs balanced in index futures':longPct<=75?'FIIs net long index futures':'FIIs heavily long index futures — bullish, but crowded',
      history:series.slice(-60)};
  }
  return out;
};
E.upcoming=function(R,days=10,syms){
  const asOf=R.asOf; const end=new Date(Date.parse(asOf)+days*864e5).toISOString().slice(0,10); const out=[];
  const by=(R.events&&R.events.bySymbol)||{};
  for(const [sym,lst] of Object.entries(by)){ if(syms&&!syms.includes(sym)) continue; lst.forEach(e=>{ if(e.date>asOf&&e.date<=end) out.push({date:e.date,sym,type:e.type,desc:e.desc}); }); }
  (R.macro||[]).forEach(e=>{ if(e.date>asOf&&e.date<=end) out.push({date:e.date,sym:'MARKET',type:e.type,desc:e.desc}); });
  (R.holidays||[]).forEach(h=>{ if(h.date>asOf&&h.date<=end) out.push({date:h.date,sym:'MARKET',type:'Market holiday',desc:h.desc}); });
  return out.sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:(a.sym==='MARKET'?-1:1));
};

// ---------- volatility context ----------
E.volContext=function(data,ctx){
  const vix=data.VIX; const idx=ctx.indexSym&&data[ctx.indexSym];
  let vixNow=null,vixPct=null,vixChg=null;
  if(vix&&vix.bars.length>20){ const c=vix.bars.map(b=>b.c); vixNow=c[c.length-1]; vixChg=r2((vixNow/c[c.length-2]-1)*100); vixPct=E.pctRank(c.slice(-252),vixNow); }
  let ivNow=null,ivPct=null; if(idx&&idx.opt&&idx.opt.iv){ ivNow=idx.opt.iv; ivPct=E.pctRank((idx.ivHist||[]).map(x=>x[1]),ivNow); }
  const hv=idx?E.hv(idx.bars,20):null;
  return {vix:vixNow&&r2(vixNow),vixChgPct:vixChg,vixPercentile:vixPct,indexIV:ivNow,indexIVPercentile:ivPct,indexHV20:hv&&r2(hv),
    pcr:idx&&idx.opt?idx.opt.pcr:null,maxPain:idx&&idx.opt?idx.opt.maxPain:null,callWall:idx&&idx.opt?idx.opt.callWall:null,putWall:idx&&idx.opt?idx.opt.putWall:null,expiry:idx&&idx.opt?idx.opt.expiry:null};
};

// ---------- the occasional options idea (defined risk only) ----------
function legsFromChain(rows,want){ // want: [{type,side,K}]
  const legs=[]; for(const w of want){ const r=rows.find(x=>x[0]===w.K); if(!r) return null; const p=w.type==='CE'?r[1]:r[5]; if(!(p>0)) return null; legs.push({type:w.type,side:w.side,K:w.K,prem:p,lots:1}); } return legs; }
function nearestK(strikes,x){ return strikes.reduce((a,b)=>Math.abs(b-x)<Math.abs(a-x)?b:a,strikes[0]); }
E.optionsIdea=function(data,ctx,futIdeas){
  const o=Object.assign({capital:500000,riskPct:1},ctx); const budget=o.capital*o.riskPct/100;
  const vc=E.volContext(data,o); const ivPct=vc.vixPercentile!=null?vc.vixPercentile:vc.indexIVPercentile;
  const reasons=[];
  const finish=(idea)=>{ const lot=idea.lot||1; const p=E.payoff(idea.legs,lot,idea.und);
    const net=idea.legs.reduce((a,l)=>a-l.side*l.prem*l.lots*lot,0);
    const maxP=p.maxProfit, maxL=p.maxLoss; const lotsFit=isFinite(maxL)&&maxL<0?Math.floor(budget/(-maxL)):0;
    return Object.assign(idea,{net:Math.round(net),netType:net>=0?'Credit':'Debit',maxProfit:isFinite(maxP)?Math.round(maxP):null,maxLoss:isFinite(maxL)?Math.round(maxL):null,
      breakevens:p.breakevens.map(b=>r2(b)),rewardRisk:isFinite(maxP)&&isFinite(maxL)&&maxL<0?r2(maxP/-maxL):null,lotsForBudget:lotsFit,volContext:vc}); };
  // 1) index idea from the real chain
  const isym=o.indexSym; const chainSet=(o.chains||{})[isym]||(o.chains||{}).NIFTY;
  const idx=isym&&data[isym];
  if(idx&&chainSet&&chainSet.length&&idx.bars.length>60){
    const asOf=idx.bars[idx.bars.length-1].t;
    const pick=chainSet.find(c=>dayDiff(asOf,c.expiry)>=5)||chainSet[chainSet.length-1];
    const dte=Math.max(1,dayDiff(asOf,pick.expiry)); const und=pick.und; const strikes=pick.rows.map(r=>r[0]).sort((a,b)=>a-b);
    const step=strikes.length>1?Math.min(...strikes.slice(1).map((k,i)=>k-strikes[i])):50;
    const sc=E.score(isym,data,null); const adx=sc.snap.adx||0;
    const ivUse=(idx.opt&&idx.opt.iv)||vc.vix||14; const em=und*ivUse/100*Math.sqrt(dte/365);
    const lot=((o.futMeta||{})[isym]||{}).lot||null;
    const atm=nearestK(strikes,und);
    const base={underlying:isym,expiry:pick.expiry,dte,und,lot,step,expectedMove:Math.round(em),iv:r2(ivUse),ivPercentile:ivPct,priced:'NSE settlement prices'};
    if(sc.score>=40&&adx>=22&&(ivPct==null||ivPct<=55)){
      const K2=nearestK(strikes,atm+Math.max(step*2,Math.round(em/step)*step)); const legs=legsFromChain(pick.rows,[{type:'CE',side:1,K:atm},{type:'CE',side:-1,K:K2}]);
      if(legs) return finish(Object.assign(base,{strategy:'Bull call spread',bias:'Bullish',legs,rationale:['Index trend score '+sc.score+' with ADX '+Math.round(adx)+' — trending up','Implied volatility is '+(ivPct==null?'not high':'at the '+ivPct+'th percentile')+', so buying premium is reasonable','Short strike near the 1σ expected move (±'+Math.round(em)+' pts) caps cost'],exit:'Exit if the index closes below the 20 EMA, or take profit at 60–70% of max profit. Close before expiry day to avoid settlement risk.'}));
    }
    if(sc.score<=-40&&adx>=22&&(ivPct==null||ivPct<=55)){
      const K2=nearestK(strikes,atm-Math.max(step*2,Math.round(em/step)*step)); const legs=legsFromChain(pick.rows,[{type:'PE',side:1,K:atm},{type:'PE',side:-1,K:K2}]);
      if(legs) return finish(Object.assign(base,{strategy:'Bear put spread',bias:'Bearish',legs,rationale:['Index trend score '+sc.score+' with ADX '+Math.round(adx)+' — trending down','Implied volatility '+(ivPct==null?'not stretched':'at the '+ivPct+'th percentile')+' keeps the spread affordable','Short strike near the 1σ expected move caps cost'],exit:'Exit if the index closes above the 20 EMA, or take profit at 60–70% of max profit. Close before expiry day.'}));
    }
    if(Math.abs(sc.score)<25&&adx<20&&ivPct!=null&&ivPct>=60){
      const d=Math.max(step*2,Math.round(em*1.2/step)*step), w=Math.max(step*2,Math.round(em*0.5/step)*step);
      const legs=legsFromChain(pick.rows,[{type:'PE',side:1,K:nearestK(strikes,atm-d-w)},{type:'PE',side:-1,K:nearestK(strikes,atm-d)},{type:'CE',side:-1,K:nearestK(strikes,atm+d)},{type:'CE',side:1,K:nearestK(strikes,atm+d+w)}]);
      if(legs) return finish(Object.assign(base,{strategy:'Iron condor',bias:'Range-bound',legs,rationale:['Index has no trend (score '+sc.score+', ADX '+Math.round(adx)+')','Implied volatility is rich at the '+ivPct+'th percentile — selling premium is paid well','Short strikes sit about 1.2σ away (±'+d+' pts); wings cap the loss'],exit:'Exit if the index closes beyond a short strike, or at 50% of max profit. Do not hold through event days (RBI, Budget, US CPI) without a plan.'}));
    }
    reasons.push('Index: no options edge today (trend score '+sc.score+', ADX '+Math.round(adx)+', IV percentile '+(ivPct==null?'n/a':ivPct)+')');
  }
  // 2) stock debit spread when implied vol is cheap vs realised
  const fl=(futIdeas||[]).filter(x=>x.kind==='stock'&&x.confidence!=='Low');
  for(const fx of fl){
    const s=data[fx.sym]; if(!s||!s.opt||!s.opt.iv) continue; const hv=E.hv(s.bars,20); if(!hv) continue;
    if(s.opt.iv>hv*0.9) { reasons.push(fx.sym+': IV '+s.opt.iv+'% not cheap vs 20-day HV '+r2(hv)+'%'); continue; }
    const und=s.opt.und||s.bars[s.bars.length-1].c; const step=s.opt.strikeStep||Math.max(5,Math.round(und*0.01/5)*5); const atm=s.opt.atm||Math.round(und/step)*step;
    const dte=Math.max(1,s.opt.dte); const em=und*s.opt.iv/100*Math.sqrt(dte/365); const width=Math.max(step*2,Math.round(em/step)*step);
    const type=fx.bias==='Long'?'CE':'PE'; const K2=fx.bias==='Long'?atm+width:atm-width;
    const pr=K=>Math.max(0.05,Math.round(E.bs(type,und,K,dte,s.opt.iv).price*20)/20);
    const legs=[{type,side:1,K:atm,prem:s.opt[type==='CE'?'ce':'pe']||pr(atm),lots:1},{type,side:-1,K:K2,prem:pr(K2),lots:1}];
    return finish({underlying:fx.sym,strategy:fx.bias==='Long'?'Bull call spread':'Bear put spread',bias:fx.bias==='Long'?'Bullish':'Bearish',expiry:s.opt.expiry,dte,und,lot:fx.lot,step,expectedMove:Math.round(em),iv:s.opt.iv,ivPercentile:null,priced:'ATM from NSE settlement; far strike estimated with Black-Scholes — check the live chain',
      legs,rationale:['Same direction as the '+fx.bias.toLowerCase()+' futures idea ('+fx.confidence+' confidence)','Implied vol '+s.opt.iv+'% is below 20-day realised vol '+r2(hv)+'% — options are cheap','Defined risk instead of a full futures lot'],exit:'Exit when the futures idea is invalidated (stop ₹'+fx.stop+'), or at 60–70% of max profit.'});
  }
  return {none:true,reasons,volContext:vc};
};

// ---------- sector rotation ----------
E.sectors=function(data,ctx){
  const b=ctx.indexSym&&data[ctx.indexSym]; const ret=(s,n)=>s.bars.length>n?r2((s.bars[s.bars.length-1].c/s.bars[s.bars.length-1-n].c-1)*100):null;
  const base21=b?ret(b,21):0;
  return Object.values(data).filter(s=>s.kind==='sector').map(s=>({sym:s.sym,name:s.name,w1:ret(s,5),m1:ret(s,21),m3:ret(s,63),rs1m:ret(s,21)!=null&&base21!=null?r2(ret(s,21)-base21):null})).sort((a,b)=>(b.rs1m||0)-(a.rs1m||0));
};

// ---------- demo F&O layer (synthetic) ----------
E.demoFno=function(data,seed=7){
  let a=seed; const rnd=()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};
  const futMeta={};
  const lastTue=(y,m)=>{ let d=new Date(Date.UTC(y,m+1,0)); while(d.getUTCDay()!==2) d=new Date(d-864e5); return d.toISOString().slice(0,10); };
  const expOf=t=>{ const d=new Date(t); let e=lastTue(d.getUTCFullYear(),d.getUTCMonth()); if(e<t){ const n=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)); e=lastTue(n.getUTCFullYear(),n.getUTCMonth()); } return e; };
  const nextExp=e=>{ const d=new Date(e); const n=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)); return lastTue(n.getUTCFullYear(),n.getUTCMonth()); };
  for(const s of Object.values(data)){
    s.kind=s.isIndex?'index':'stock';
    const bars=s.bars, n=bars.length, from=n-90; let oi=s.isIndex?1.2e7:(2e6+rnd()*8e6); const fut=[];
    for(let i=from;i<n;i++){ const b=bars[i]; const e=expOf(b.t); const dte=Math.max(0,Math.round((Date.parse(e)-Date.parse(b.t))/864e5)); const bas=1+0.07*dte/365+(rnd()-0.5)*0.001;
      const ret=b.c/bars[i-1].c-1; const ch=Math.round(oi*(Math.sign(ret)*(0.01+rnd()*0.03)*(rnd()<0.62?1:-1)+(rnd()-0.5)*0.02)); oi=Math.max(1e5,oi+ch);
      const near=Math.round(oi*(dte<5?0.45:0.85));
      fut.push([b.t,r2(tick(b.o*bas)),r2(tick(b.h*bas)),r2(tick(b.l*bas)),r2(tick(b.c*bas)),r2(tick(b.c*bas)),near,ch,Math.round(2000+rnd()*40000),e,Math.round(oi),ch,b.c]); }
    s.fut=fut; const lastE=fut[fut.length-1][9];
    const px=bars[n-1].c; const rawLot=(1500000+rnd()*900000)/px; const mag=Math.pow(10,Math.floor(Math.log10(rawLot))); const lotR=Math.max(1,Math.round(rawLot/(mag/4))*(mag/4));
    futMeta[s.sym]={lot:s.isIndex?75:lotR,expiry:lastE,nextExpiry:nextExp(lastE)};
    const last=bars[n-1]; const hv=E.hv(bars,20)||20; const iv=r2(hv*(0.8+rnd()*0.5)); const dte=Math.max(1,Math.round((Date.parse(lastE)-Date.parse(last.t))/864e5));
    const step=last.c>5000?100:last.c>1000?20:last.c>300?5:2.5; const atm=Math.round(last.c/step)*step;
    s.opt={date:last.t,expiry:lastE,dte,und:last.c,atm,ce:r2(E.bs('CE',last.c,atm,dte,iv).price),pe:r2(E.bs('PE',last.c,atm,dte,iv).price),iv,pcr:r2(0.6+rnd()*0.7),maxPain:atm,callWall:atm+step*4,putWall:atm-step*4,strikeStep:step};
    s.ivHist=bars.slice(-120).map((b,k)=>[b.t,r2(iv*(0.85+0.3*rnd()))]);
  }
  // demo VIX
  const idxS=Object.values(data).find(s=>s.isIndex); const vbars=[]; let v=13;
  idxS.bars.forEach((b,i)=>{ const r=i?b.c/idxS.bars[i-1].c-1:0; v=clamp(v*(1-r*4)+(rnd()-0.5)*0.4,9,32); vbars.push({t:b.t,o:r2(v),h:r2(v*1.03),l:r2(v*0.97),c:r2(v),v:0}); });
  data.VIX={sym:'VIX',name:'India VIX (demo)',sector:'',kind:'vix',bars:vbars,fut:[],demo:true,isIndex:true};
  // demo chain for the index
  const chains={}; const L=idxS.bars[idxS.bars.length-1]; const iv=r2(v); const step=50; const atm=Math.round(L.c/step)*step;
  const e1=futMeta[idxS.sym].expiry, e2=futMeta[idxS.sym].nextExpiry;
  chains[idxS.sym]=[e1,e2].map(e=>{ const dte=Math.max(1,Math.round((Date.parse(e)-Date.parse(L.t))/864e5)); const rows=[]; for(let k=-20;k<=20;k++){ const K=atm+k*step; const iv2=iv*(1+Math.abs(k)*0.008);
    rows.push([K,r2(Math.max(0.05,E.bs('CE',L.c,K,dte,iv2).price)),Math.round(3e6*Math.exp(-Math.abs(k-4)/6)),0,0,r2(Math.max(0.05,E.bs('PE',L.c,K,dte,iv2).price)),Math.round(3e6*Math.exp(-Math.abs(k+4)/6)),0,0]); }
    return {expiry:e,und:L.c,rows}; });
  idxS.opt=Object.assign(idxS.opt||{},{iv});
  return {futMeta,chains,ban:['KAVERITEX']};
};
})(DD);
if(typeof module!=='undefined') module.exports=DD;
