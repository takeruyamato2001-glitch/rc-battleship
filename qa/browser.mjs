import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const duration=Number(process.env.QA_SECONDS||90)*1000;
assert.ok(Number.isFinite(duration)&&duration>0,'Invalid QA_SECONDS');
const errors=[],warnings=[],samples=[],checks={},memorySamples=[];
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
page.on('pageerror',e=>errors.push(String(e)));
page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')warnings.push(m.text());});
await page.addInitScript(()=>{
 localStorage.setItem('rc-quality','PHOTOREAL');localStorage.setItem('rc-ao','on');
 window.qaContextLosses=[];
 document.addEventListener('webglcontextlost',e=>window.qaContextLosses.push({id:e.target.id,time:performance.now()}),true);
});
page.on('crash',()=>errors.push('Browser page crashed'));
const cdp=await page.context().newCDPSession(page);
async function memorySample(activeMs,round){
 // Measure after an explicit collection only at coarse intervals; this is diagnostic, not a GPU benchmark.
 await cdp.send('HeapProfiler.collectGarbage');
 const heap=await cdp.send('Runtime.getHeapUsage');
 const nodes=await cdp.send('Memory.getDOMCounters');
 const data={activeMs,round,heap,nodes};
 memorySamples.push(data);console.log('Post-GC memory:',JSON.stringify(data));
}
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
 let previous=0, moved=false,combatObserved=false,activeMs=0,round=1,nextMemory=300000;const start=Date.now();checks.rounds=[];
 await memorySample(0,round);
 while(activeMs<duration){
  assert.ok(Date.now()-start<duration+600000,'Excessive restart or stall overhead');
  const cycleStart=Date.now();
  await page.keyboard.down('w');await page.keyboard.down('a');
  await page.waitForTimeout(2000);await page.keyboard.up('a');
  await page.keyboard.press('Space');await page.keyboard.up('w');
  await page.waitForTimeout(1000);
  const r=await page.evaluate(()=>{const x=window.rcPerf.report();const overlay=document.querySelector('#overlay');return {elapsed:x.startupElapsed,fps:x.averageFPS,samples:x.samples,quality:x.quality,contextLosses:window.qaContextLosses.slice(),hidden:document.hidden,last:x.rows.at(-1),menu:getComputedStyle(overlay).display==='none'?null:overlay.querySelector('h1')?.textContent,history:x.history,audioHistory:x.audioHistory,activeAudio:x.activeAudio,loops:x.loops,heap:performance.memory?.usedJSHeapSize??null};});
  samples.push({...r,round});assert.equal(errors.length,0,errors.join('\n'));assert.equal(r.quality,'PHOTOREAL');assert.deepEqual(r.contextLosses,[],'WebGL context lost');assert.equal(r.hidden,false,'Page became hidden');
  if(r.menu==='作戦成功'||r.menu==='作戦失敗'){
   checks.rounds.push({round,result:r.menu,elapsed:r.elapsed});console.log('Round ended:',round,r.menu,r.elapsed);
   await page.locator('#again').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:30000});await page.waitForFunction(()=>window.rcPerf?.report().samples>5,{timeout:120000});round++;previous=0;continue;
  }
  assert.equal(r.menu,null,'Unexpected menu: '+r.menu);assert.ok(r.elapsed>previous,'Frame loop stopped');previous=r.elapsed;activeMs+=Date.now()-cycleStart;
  if(activeMs>=nextMemory){await memorySample(activeMs,round);nextMemory+=300000;}
  moved ||= Math.abs(r.last?.playerSpeed||0)>.01;
  combatObserved ||= (r.last?.shots||0)>0||(r.last?.effects||0)>0;
  assert.ok(Number.isFinite(r.fps)&&r.fps>0,'Invalid FPS');
  assert.ok(Number.isFinite(r.last?.total),'Invalid CPU timing');
  assert.ok(r.samples<=3600,'Frame diagnostics ring exceeded capacity');
  assert.ok(Number.isInteger(r.history)&&r.history>=0&&r.history<=40,'Replay history exceeded bounded window');
  assert.ok(Number.isInteger(r.audioHistory)&&r.audioHistory>=0,'Invalid audio history');
  assert.ok(r.last.wakePoints<=r.last.ships*40,'Wake history exceeded bounded window');
  assert.ok(r.last?.mainStats?.ssao===true,'PHOTOREAL renderer or SSAO unavailable');
  assert.equal(errors.length,0,errors.join('\n'));
 }
 assert.ok(moved,'Player movement not observed');checks.movement=true;
 assert.ok(combatObserved,'No combat activity observed');checks.combatActivity=true;
 await memorySample(activeMs,round);
 assert.ok(activeMs>=duration,'Requested active duration not reached');
 assert.deepEqual(await page.evaluate(()=>window.qaContextLosses),[],'WebGL context lost');
 checks.noContextLoss=true;checks.boundedHistory=true;checks.durationMs=Date.now()-start;checks.activeMs=activeMs;checks.roundCount=round;console.log(JSON.stringify(checks));
} finally {
 await fs.writeFile('qa-results/diagnostics.json',JSON.stringify({errors,warnings,samples,checks,memorySamples},null,2));
 await page.screenshot({path:'qa-results/final.png'}).catch(()=>{});
 const report=await page.evaluate(()=>window.rcPerf?.report()).catch(()=>null);
 await fs.writeFile('qa-results/performance.json',JSON.stringify(report));
 await browser.close();
}
