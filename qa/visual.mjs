import {chromium} from 'playwright';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const fixture=String.raw`
window.qaVisual={
 setup(mode){
  stopAudio();reset();warming=true;paused=false;running=true;clock=8;
  cameraTracks.clear();shipDrawCache.clear();renderEpoch++;
  const p=player();Object.assign(p,{x:-3,z:0,a:-Math.PI/2,s:.3});aim=p.a;
  ships.forEach((s,i)=>{if(i){s.x=-6+i*1.5;s.z=i%2?2:-2;s.a=-Math.PI/2;s.s=.25;}s.wake=Array.from({length:24},(_,j)=>({x:s.x-(24-j)*.023,z:s.z,a:s.a,t:clock-(24-j)*.08,s:s.s}));});
  if(mode==='combat'){effects=[{x:1,z:0,age:.55,big:true},{x:-1,z:1,age:.25,big:false}];shots=[{x:-2,z:0,tx:2,tz:1,age:.2,d:.9,side:0,damage:.65,torp:false}];}
  if(mode==='wave'){beam={age:1.2,victims:[]};}
 },
 draw(capture=false){
  shipDrawCache.clear();renderEpoch++;
  const t=performance.now();render(main,false,zoom);render(mon,true,cz);const ms=performance.now()-t;
  const a=main.perfStats(),b=mon.perfStats();
  return {ms,main:a,monitor:b,assets:{photo:main.photoAssets,scenery:main.sceneryAssets,equipment:main.equipmentAssets},images:capture?[$('main').toDataURL('image/png'),$('monitor').toDataURL('image/png')]:null};
 }
};
`;
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[],results=[];
await fs.mkdir('qa-results',{recursive:true});
const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
async function capture(legacy){
 const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
 page.on('pageerror',e=>errors.push(String(e)));
 await page.addInitScript(()=>{let n=123456789;Math.random=()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296};localStorage.setItem('rc-quality','PHOTOREAL');localStorage.setItem('rc-ao','on');});
 await page.route('**/game.js*',async route=>{const response=await route.fetch();assert.ok(response.ok());await route.fulfill({response,body:(await response.text())+'\n'+fixture});});
 try{
  await page.goto('http://127.0.0.1:8000/'+(legacy?'?renderPrep=legacy':''),{waitUntil:'domcontentloaded'});
  await page.locator('#start:enabled').waitFor({timeout:180000});await page.locator('#start').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
  await page.waitForFunction(()=>window.qaVisual&&window.rcPerf?.report().samples>5,undefined,{timeout:120000});
  const captures={};
  for(const mode of ['cruise','combat','wave']){
   await page.evaluate(mode=>window.qaVisual.setup(mode),mode);
   const frames=[];for(let i=0;i<12;i++)frames.push(await page.evaluate(()=>window.qaVisual.draw()));
   const last=await page.evaluate(()=>window.qaVisual.draw(true));
   assert.equal(last.main.ssao,true);assert.equal(last.main.renderPrep,legacy?'legacy':'optimized');assert.equal(last.monitor.renderPrep,last.main.renderPrep);
   captures[mode]={last,medianMs:median(frames.slice(3).map(x=>x.ms)),frames:frames.map(x=>({ms:x.ms,main:x.main.prepareMs,monitor:x.monitor.prepareMs}))};
   for(let i=0;i<2;i++)await fs.writeFile('qa-results/'+(legacy?'legacy':'optimized')+'-'+mode+'-'+i+'.png',Buffer.from(last.images[i].split(',')[1],'base64'));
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
 const base=await capture(true),candidate=await capture(false);
 for(const mode of Object.keys(base)){
  const a=base[mode],b=candidate[mode];assert.deepEqual(a.last.assets,b.last.assets,'Asset availability differs');
  for(let i=0;i<2;i++){
   const d=diff(a.last.images[i],b.last.images[i]);await fs.writeFile('qa-results/diff-'+mode+'-'+i+'.png',d.png);
   const key=i?'monitor':'main',x=a.last[key],y=b.last[key];
   const row={mode,camera:key,mae:d.mae,changedFraction:d.changedFraction,baselineCalls:x.calls,candidateCalls:y.calls,baselineTriangles:x.triangles,candidateTriangles:y.triangles,baselineMedianMs:a.medianMs,candidateMedianMs:b.medianMs};results.push(row);console.log(JSON.stringify(row));
   assert.ok(d.mae<=2&&d.changedFraction<=.02,'Visual regression: '+mode+' '+key);
  }
 }
 assert.equal(errors.length,0,errors.join('\n'));console.log('Visual checks:',results.length);
}finally{await fs.writeFile('qa-results/visual.json',JSON.stringify({results,errors},null,2));await browser.close();}
