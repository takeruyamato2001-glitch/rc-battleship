import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const duration=Number(process.env.QA_SECONDS||90)*1000;
const errors=[],warnings=[],samples=[],memory=[],checks={};
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
page.on('pageerror',e=>errors.push(String(e)));page.on('crash',()=>errors.push('Browser page crashed'));
const cdp=await page.context().newCDPSession(page);
page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')warnings.push(m.text());});
await page.addInitScript(()=>{localStorage.setItem('rc-quality','PHOTOREAL');localStorage.setItem('rc-ao','on');window.__qaContextLoss=0;document.addEventListener('webglcontextlost',()=>window.__qaContextLoss++,true);});
await fs.mkdir('qa-results',{recursive:true});
try {
 await page.goto('http://127.0.0.1:8000/',{waitUntil:'domcontentloaded'});
 await page.locator('#start:enabled').waitFor({timeout:180000});
 await page.locator('#start').click();
 await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
 await page.waitForFunction(()=>window.rcPerf?.report().samples>5,{timeout:120000});
 const autoBefore=await page.locator('#auto').textContent();
 await page.keyboard.press('f');assert.notEqual(await page.locator('#auto').textContent(),autoBefore);await page.keyboard.press('f');assert.equal(await page.locator('#auto').textContent(),autoBefore);checks.autoToggle=true;
 const replayBefore=await page.locator('#replayToggle').getAttribute('aria-pressed');await page.locator('#replayToggle').click();assert.notEqual(await page.locator('#replayToggle').getAttribute('aria-pressed'),replayBefore);await page.locator('#replayToggle').click();assert.equal(await page.locator('#replayToggle').getAttribute('aria-pressed'),replayBefore);checks.replayToggle=true;
 await page.keyboard.press('p');await page.locator('#resume').waitFor({timeout:30000});await page.locator('#resume').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:30000});checks.pauseResume=true;
 let previous=0, moved=false,combatObserved=false,activeMs=0,round=1;const start=Date.now();checks.rounds=[];let nextMemory=120000;checks.contextLoss=0;
 while(activeMs<duration){
  assert.ok(Date.now()-start<duration+600000,'Excessive restart or stall overhead');
  const cycleStart=Date.now();
  await page.keyboard.down('w');await page.keyboard.down('a');
  await page.waitForTimeout(2000);await page.keyboard.up('a');
  await page.keyboard.press('Space');await page.keyboard.up('w');
  await page.waitForTimeout(1000);
  const r=await page.evaluate(()=>{const x=window.rcPerf.report();const overlay=document.querySelector('#overlay');return {elapsed:x.startupElapsed,fps:x.averageFPS,samples:x.samples,quality:x.quality,last:x.rows.at(-1),menu:getComputedStyle(overlay).display==='none'?null:overlay.querySelector('h1')?.textContent,heap:performance.memory?.usedJSHeapSize??null,contextLoss:window.__qaContextLoss,history:x.history,audioHistory:x.audioHistory,activeAudio:x.activeAudio,loops:x.loops};});
  samples.push({...r,round});checks.contextLoss=r.contextLoss;assert.equal(r.contextLoss,0,'WebGL context lost');assert.equal(errors.length,0,errors.join('\n'));assert.equal(r.quality,'PHOTOREAL');
  if(r.menu==='作戦成功'||r.menu==='作戦失敗'){
   checks.rounds.push({round,result:r.menu,elapsed:r.elapsed});console.log('Round ended:',round,r.menu,r.elapsed);
   await page.locator('#again').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:30000});await page.waitForFunction(()=>window.rcPerf?.report().samples>5,{timeout:120000});round++;previous=0;continue;
  }
  assert.equal(r.menu,null,'Unexpected menu: '+r.menu);assert.ok(r.elapsed>previous,'Frame loop stopped');previous=r.elapsed;activeMs+=Date.now()-cycleStart;
  moved ||= Math.abs(r.last?.playerSpeed||0)>.01;
  combatObserved ||= (r.last?.shots||0)>0||(r.last?.effects||0)>0;
  assert.ok(Number.isFinite(r.fps)&&r.fps>0,'Invalid FPS');
  assert.ok(Number.isFinite(r.last?.total),'Invalid CPU timing');
  assert.ok(r.last?.mainStats?.ssao===true,'PHOTOREAL renderer or SSAO unavailable');
  assert.equal(errors.length,0,errors.join('\n'));
  if(duration>=300000&&activeMs>=nextMemory){
   await cdp.send('HeapProfiler.collectGarbage');const heap=await cdp.send('Runtime.getHeapUsage');assert.ok(Number.isFinite(heap.usedSize));
   const row={activeMs,round,usedBytes:heap.usedSize,backingBytes:heap.backingStorageSize??null,main:{geometries:r.last.mainStats.geometries,textures:r.last.mainStats.textures,programs:r.last.mainStats.programs},monitor:{geometries:r.last.monitorStats?.geometries??null,textures:r.last.monitorStats?.textures??null,programs:r.last.monitorStats?.programs??null}};memory.push(row);console.log('Memory checkpoint:',JSON.stringify(row));nextMemory=activeMs+60000;
  }
 }
 assert.ok(moved,'Player movement not observed');checks.movement=true;
 assert.ok(combatObserved,'No combat activity observed');checks.combatActivity=true;
 if(duration>=900000){
  assert.ok(memory.length>=10,'Insufficient memory samples');const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];const first=memory.filter(m=>m.activeMs>=300000).slice(0,5),last=memory.slice(-5);assert.equal(first.length,5);
  const metrics=[['jsHeap',m=>m.usedBytes,24*1024*1024,.35],...['main','monitor'].flatMap(k=>['geometries','textures','programs'].map(v=>[k+'.'+v,m=>m[k][v],8,.2]))];
  checks.memory=metrics.filter(([,get])=>[...first,...last].every(m=>Number.isFinite(get(m)))).map(([metric,get,abs,ratio])=>{const early=median(first.map(get)),late=median(last.map(get)),growth=late-early;return {metric,early,late,growth,limit:Math.max(abs,early*ratio),pass:growth<=Math.max(abs,early*ratio)};});console.log('Memory assessment:',JSON.stringify(checks.memory));assert.ok(checks.memory.every(m=>m.pass),'Sustained resource growth exceeds QA threshold');
 }
 checks.durationMs=Date.now()-start;checks.activeMs=activeMs;checks.roundCount=round;console.log(JSON.stringify(checks));
} finally {
 await fs.writeFile('qa-results/diagnostics.json',JSON.stringify({errors,warnings,samples,memory,checks},null,2));
 await page.screenshot({path:'qa-results/final.png'}).catch(()=>{});
 const report=await page.evaluate(()=>window.rcPerf?.report()).catch(()=>null);
 await fs.writeFile('qa-results/performance.json',JSON.stringify(report));
 await browser.close();
}
