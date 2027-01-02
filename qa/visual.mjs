import {chromium} from 'playwright';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const fixture=String.raw`
window.qaVisual={
 setup(mode){
  let seed=123456789;Math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  stopAudio();reset();warming=true;paused=false;running=true;clock=8;frameDt=1/60;
  cameraTracks.clear();shipDrawCache.clear();renderEpoch++;
  const p=player();Object.assign(p,{x:-3,z:0,a:-Math.PI/2,s:.3});aim=p.a;
  ships.forEach((s,i)=>{if(i){s.x=-6+i*1.5;s.z=i%2?2:-2;s.a=-Math.PI/2;s.s=.25;}s.wake=Array.from({length:24},(_,j)=>({x:s.x-(24-j)*.023,z:s.z,a:s.a,t:clock-(24-j)*.08,s:s.s}));});
  if(mode==='combat'){effects=[{x:1,z:0,age:.55,big:true},{x:-1,z:1,age:.25,big:false}];shots=[{x:-2,z:0,tx:2,tz:1,age:.2,d:.9,side:0,damage:.65,torp:false}];}
  if(mode==='wave'){beam={age:1.2,victims:[]};}
 },
 draw(index,capture=false){
  // Freeze AI but move ships along an identical deterministic trajectory.
  clock=8+index/60;ships.forEach((s,i)=>{s.x=(i?-6+i*1.5:-3)+index*.004*(i%3+1);});
  if(beam)beam.age=1.2+index/60;
  window.__qaShadow={main:capture||index%6===1,monitor:capture||index%6===4};
  shipDrawCache.clear();renderEpoch++;
  const drainStart=performance.now();main.qaDrain();mon.qaDrain();const drainMs=performance.now()-drainStart;
  const t=performance.now();render(main,false,zoom);render(mon,true,cz);const ms=performance.now()-t;
  const a=main.perfStats(),b=mon.perfStats();
  return {ms,drainMs,main:a,monitor:b,assets:{photo:main.photoAssets,scenery:main.sceneryAssets,equipment:main.equipmentAssets},images:capture?[$('main').toDataURL('image/png'),$('monitor').toDataURL('image/png')]:null};
 }
};
`;
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[],results=[];
await fs.mkdir('qa-results',{recursive:true});
const quantile=(a,p)=>a.slice().sort((x,y)=>x-y)[Math.floor((a.length-1)*p)];
const median=a=>quantile(a,.5);
const raw=[];
async function capture(legacy,trial){
 const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
 page.on('pageerror',e=>errors.push(String(e)));
 await page.addInitScript(()=>{let n=123456789;Math.random=()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296};localStorage.setItem('rc-quality','PHOTOREAL');localStorage.setItem('rc-ao','on');});
 // Inject the test-only shadow schedule; production renderer remains unchanged.
 await page.route('**/three-renderer.js*',async route=>{const response=await route.fetch();assert.ok(response.ok());const source=await response.text();const anchor='const shadowUpdate=renderer.shadowMap.enabled&&(!shadowInitialized||(warming?frame%4===shadowPhase:frame%shadowPeriod===(legacyShadow?shadowPhase:canvas.id===\'monitor\'?4:1)));';assert.equal(source.split(anchor).length,2,'Shadow benchmark hook not found');const hook='return {draw,photoAssets,sceneryAssets,equipmentAssets,';assert.equal(source.split(hook).length,2,'Drain benchmark hook not found');const instrumented=source.replace(anchor,anchor.replace('&&(', '&&(window.__qaShadow?!!window.__qaShadow[canvas.id]:(').replace(')));','))));')).replace(hook,'return {qaDrain(){glPerf.finish();},draw,photoAssets,sceneryAssets,equipmentAssets,');await route.fulfill({response,body:instrumented});});
 await page.route('**/game.js*',async route=>{const response=await route.fetch();assert.ok(response.ok());await route.fulfill({response,body:(await response.text())+'\n'+fixture});});
 try{
  await page.goto('http://127.0.0.1:8000/'+(legacy?'?renderPrep=legacy':''),{waitUntil:'domcontentloaded'});
  await page.locator('#start:enabled').waitFor({timeout:180000});await page.locator('#start').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
  await page.waitForFunction(()=>window.qaVisual&&window.rcPerf?.report().samples>5,undefined,{timeout:120000});
  const captures={};
  for(const mode of ['cruise','combat','wave']){
   await page.evaluate(mode=>window.qaVisual.setup(mode),mode);
   const frames=[];for(let i=0;i<48;i++){const x=await page.evaluate(i=>window.qaVisual.draw(i),i);assert.equal(x.main.shadowUpdate,i%6===1);assert.equal(x.monitor.shadowUpdate,i%6===4);assert.equal(x.main.ssao,true);assert.equal(x.monitor.ssao,true);if(i>=12)frames.push({ms:x.ms,drainMs:x.drainMs,main:x.main,monitor:x.monitor});}
   const last=await page.evaluate(()=>window.qaVisual.draw(48,true));assert.equal(last.main.shadowUpdate,true);assert.equal(last.monitor.shadowUpdate,true);
   assert.equal(last.main.ssao,true);assert.equal(last.main.renderPrep,legacy?'legacy':'optimized');assert.equal(last.monitor.renderPrep,last.main.renderPrep);
   captures[mode]={last,medianMs:median(frames.map(x=>x.ms)),p95Ms:quantile(frames.map(x=>x.ms),.95),frames};
   raw.push({trial,legacy,mode,frames});
   for(let i=0;i<2;i++)await fs.writeFile('qa-results/'+trial+'-'+(legacy?'legacy':'optimized')+'-'+mode+'-'+i+'.png',Buffer.from(last.images[i].split(',')[1],'base64'));
  }
  return captures;
 }finally{await page.close();}
}
function diff(a,b){
 const p=PNG.sync.read(Buffer.from(a.split(',')[1],'base64')),q=PNG.sync.read(Buffer.from(b.split(',')[1],'base64'));
 assert.equal(p.width,q.width);assert.equal(p.height,q.height);
 let sum=0,changed=0,lo=255,hi=0;const n=p.width*p.height,delta=new PNG({width:p.width,height:p.height});
 for(let i=0;i<p.data.length;i+=4){let max=0;for(let c=0;c<3;c++){const x=p.data[i+c],y=q.data[i+c],d=Math.abs(x-y);sum+=d;max=Math.max(max,d);lo=Math.min(lo,x);hi=Math.max(hi,x);delta.data[i+c]=Math.min(255,d*5);}delta.data[i+3]=255;if(max>12)changed++;}
 assert.ok(hi-lo>25,'Baseline image is blank or nearly uniform');
 return {mae:sum/(n*3),changedFraction:changed/n,png:PNG.sync.write(delta)};
}
try{
 const pairs=[];
 // ABBA: reverse the order for the second independent browser-context pair.
 for(let trial=1;trial<=2;trial++){
  let a,b;if(trial===1){a=await capture(true,trial);b=await capture(false,trial);}else{b=await capture(false,trial);a=await capture(true,trial);}
  pairs.push({a,b});
  for(const mode of Object.keys(a)){
   const x=a[mode],y=b[mode];assert.deepEqual(x.last.assets,y.last.assets,'Asset availability differs');
   for(let j=0;j<x.frames.length;j++)for(const camera of ['main','monitor']){
    const p=x.frames[j][camera],q=y.frames[j][camera];
    assert.equal(p.shadowUpdate,q.shadowUpdate,'Shadow schedule mismatch');
    assert.equal(p.calls,q.calls,'Draw calls mismatch: '+mode+' '+camera+' '+j);
    assert.equal(p.triangles,q.triangles,'Triangles mismatch: '+mode+' '+camera+' '+j);
   }
   for(let i=0;i<2;i++){
    const d=diff(x.last.images[i],y.last.images[i]);await fs.writeFile('qa-results/'+trial+'-diff-'+mode+'-'+i+'.png',d.png);
    const camera=i?'monitor':'main';
    const row={trial,mode,camera,mae:d.mae,changedFraction:d.changedFraction,baselineCalls:x.last[camera].calls,candidateCalls:y.last[camera].calls,baselineTriangles:x.last[camera].triangles,candidateTriangles:y.last[camera].triangles,baselineMedianMs:x.medianMs,candidateMedianMs:y.medianMs,baselineP95Ms:x.p95Ms,candidateP95Ms:y.p95Ms};
    results.push(row);console.log(JSON.stringify(row));
    assert.ok(d.mae<=2&&d.changedFraction<=.02,'Visual regression: '+mode+' '+camera);
   }
  }
 }
 const performance=[];
 for(const mode of ['cruise','combat','wave'])for(const group of ['all','shadow','ordinary']){
  const measurements=pairs.map(({a,b},i)=>{
   const select=x=>x[mode].frames.filter(f=>group==='all'||(group==='shadow')===(f.main.shadowUpdate||f.monitor.shadowUpdate));
   const measure=x=>{const f=select(x);return {count:f.length,medianMs:median(f.map(v=>v.ms)),p95Ms:quantile(f.map(v=>v.ms),.95),drainMedianMs:median(f.map(v=>v.drainMs)),prepareMedianMs:median(f.map(v=>v.main.prepareMs+v.monitor.prepareMs)),submitMedianMs:median(f.map(v=>v.main.submitMs+v.monitor.submitMs))};};
   const baseline=measure(a),candidate=measure(b);
   return {trial:i+1,baseline,candidate,deltaMs:candidate.medianMs-baseline.medianMs,deltaRatio:candidate.medianMs/Math.max(.001,baseline.medianMs)-1};
  });
  const regression=measurements.every(m=>m.deltaRatio>.15&&m.deltaMs>.3);
  const row={mode,group,measurements,regression};performance.push(row);console.log('Performance comparison:',JSON.stringify(row));
 }
 await fs.writeFile('qa-results/visual-performance.json',JSON.stringify(performance,null,2));
 assert.equal(errors.length,0,errors.join('\n'));
 assert.ok(!performance.some(p=>p.regression),'Repeated performance regression (>15% and >0.3ms in both trials)');
 console.log('Visual checks:',results.length,'paired frames:',2*3*36);
}finally{await fs.writeFile('qa-results/visual.json',JSON.stringify({measurement:'CPU submission after test-only GPU queue drain; drain time reported separately, not a GPU FPS benchmark',results,errors,raw},null,2));await browser.close();}
