import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// Appended only to the local test browser response; never shipped in game.js.
const fixture = String.raw`
const qaVoice=[];
const qaOriginalVoice=playWaveVoice;
playWaveVoice=function(i){const ok=qaOriginalVoice(i);if(ok)qaVoice.push(i);return ok;};
window.qaScenario={
 setup(finalOnly=false){
  stopAudio();reset();cameraTracks.clear();shipDrawCache.clear();renderEpoch++;
  running=true;paused=false;$('overlay').style.display='none';window.rcPerf.clear();
  const p=player();Object.assign(p,{x:-8,z:0,a:-Math.PI/2,s:0,cd:0});aim=p.a;
  ships.filter(s=>s.side===1).forEach((s,i)=>Object.assign(s,{x:-10,z:i?1:-1,a:p.a,cd:1e6}));
  const e=ships.filter(s=>s.side===2);
  e.forEach((s,i)=>Object.assign(s,{x:4,z:i===0?0:4.2,a:-Math.PI/2,goal:-Math.PI/2,turn:1e6,cd:1e6,h:i===0||(!finalOnly&&i===1)?s.max:0,dead:i===0||(!finalOnly&&i===1)?0:8}));
  qaVoice.length=0;
 },
 state(){return {ready:waveReady(),charge,used,beam:!!beam,replay:replay?{wave:!!replay.wave,forced:!!replay.forced,id:replay.s.id}:null,voices:qaVoice.slice(),voiceLoaded:!!waveVoiceBuffer,audio:ac?.state,abortCount:window.rcWaveAudio.abortCount,enemy:ships.filter(s=>s.side===2).map(s=>({id:s.id,h:s.h,max:s.max})),menu:$('overlay').style.display==='none'?null:$('overlay').querySelector('h1')?.textContent};},
 lifecycle(){
  this.setup();
  const results=[];
  try{
   for(let i=0;i<12;i++){
    if(!playWaveVoice(0))throw Error('Wave voice not available');
    const src=waveVoiceSource,gain=waveVoiceGain;
    let sourceDisconnects=0,gainDisconnects=0;
    const sd=src.disconnect.bind(src),gd=gain.disconnect.bind(gain);
    src.disconnect=(...args)=>{sourceDisconnects++;return sd(...args);};
    gain.disconnect=(...args)=>{gainDisconnects++;return gd(...args);};
    cancelWaveVoice();
    results.push({sourceDisconnects,gainDisconnects,active:activeAudio.has(src),cleared:waveVoiceSource===null&&waveVoiceGain===null&&waveVoiceStep===0});
   }
   clock=10;audioHistory=[{t:5},{t:6},{t:6.01},{t:9.9}];pruneAudioHistory();
   return {results,retained:audioHistory.map(x=>x.t),activeAudio:activeAudio.size,loops:loops.size};
  }finally{this.setup();}
 },
 hud(){
  const prior=legacyHudWrites;
  const ids=['labels','monlabels','mainsight','monsight','energyPanel','toast'];
  const snapshot=()=>ids.map(id=>$(id).outerHTML);
  const draw=()=>{labels(I());labels(I(),'monlabels');sight(I(),'mainsight',false);sight(I(),'monsight',true);updateEnergyHUD();};
  const observer=new MutationObserver(()=>{});
  for(const id of ids)observer.observe($(id),{subtree:true,attributes:true,characterData:true,childList:true});
  const run=legacy=>{
   legacyHudWrites=legacy;this.setup();const p=player();Object.assign(p,{x:0,z:0,a:0,s:0});aim=0;
   const enemy=ships.filter(v=>v.side===2);enemy.forEach((v,i)=>{v.h=i?0:v.max;v.x=.25;v.z=.25;});
   const states=[];
   draw();states.push(snapshot());observer.takeRecords();for(let i=0;i<10;i++)draw();const stableWrites=observer.takeRecords().length;
   enemy[0].x=.5;enemy[0].h=enemy[0].max/2;draw();states.push(snapshot());
   held=true;charge=4.5;draw();states.push(snapshot());
   held=false;charge=0;beam={age:0,victims:[]};draw();states.push(snapshot());
   beam=null;draw();states.push(snapshot());
   return {states,stableWrites};
  };
  try{const baseline=run(true),candidate=run(false);return {baseline,candidate};}
  finally{observer.disconnect();legacyHudWrites=prior;this.setup();}
 },
 sink(){const s=ships.find(s=>s.side===2&&s.h>0);lastImpact={x:s.x-1,z:s.z,tx:s.x,tz:s.z};hit(s,s.h);}
};
`;
const errors=[],checks={},states=[];
await fs.mkdir('qa-results',{recursive:true});
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
page.on('pageerror',e=>errors.push(String(e)));
await page.addInitScript(()=>{localStorage.setItem('rc-quality','PHOTOREAL');localStorage.setItem('rc-ao','on');localStorage.setItem('rc-replay','on');});
await page.route('**/game.js*',async route=>{const response=await route.fetch();assert.ok(response.ok());await route.fulfill({response,body:(await response.text())+'\n'+fixture});});
const state=()=>page.evaluate(()=>window.qaScenario.state());
const wait=async predicate=>page.waitForFunction(predicate,undefined,{timeout:180000,polling:100});
const replayOn=async on=>{if((await page.locator('#replayToggle').getAttribute('aria-pressed'))!==String(on))await page.locator('#replayToggle').click();};
try{
 await page.goto('http://127.0.0.1:8000/',{waitUntil:'domcontentloaded'});
 await page.locator('#start:enabled').waitFor({timeout:180000});await page.locator('#start').click();await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
 await wait(()=>!!window.qaScenario&&window.rcPerf.report().samples>5);
 await page.evaluate(()=>window.qaScenario.setup());
 const hud=await page.evaluate(()=>window.qaScenario.hud());
 assert.deepEqual(hud.candidate.states,hud.baseline.states,'HUD output differs from legacy writes');
 assert.ok(hud.baseline.stableWrites>0,'Legacy HUD mutation baseline missing');
 assert.ok(hud.candidate.stableWrites<hud.baseline.stableWrites,'Unchanged HUD mutations were not reduced');
 checks.hudOutputParity=true;checks.hudWrites={baseline:hud.baseline.stableWrites,candidate:hud.candidate.stableWrites};
 console.log('HUD mutation comparison:',JSON.stringify(checks.hudWrites));
 let a=await state();assert.ok(a.voiceLoaded,'Wave voice asset unavailable');assert.equal(a.audio,'running','Audio context not running');
 const lifecycle=await page.evaluate(()=>window.qaScenario.lifecycle());
 assert.equal(lifecycle.results.length,12);
 for(const x of lifecycle.results){assert.equal(x.sourceDisconnects,1);assert.equal(x.gainDisconnects,1);assert.equal(x.active,false);assert.equal(x.cleared,true);}
 assert.deepEqual(lifecycle.retained,[6.01,9.9]);assert.equal(lifecycle.activeAudio,0);assert.equal(lifecycle.loops,0);
 checks.audioLifecycle=true;checks.audioHistoryExpiry=true;console.log('Audio lifecycle checks:',JSON.stringify(lifecycle));
 await page.keyboard.down('Space');await wait(()=>window.qaScenario.state().charge>=.3);
 await page.keyboard.up('Space');await wait(()=>window.qaScenario.state().abortCount>0);
 a=await state();assert.equal(a.beam,false);assert.equal(a.used,false);checks.abort=true;states.push({phase:'abort',...a});
 await page.evaluate(()=>window.qaScenario.setup());
 await page.keyboard.down('Space');await wait(()=>window.qaScenario.state().ready);
 a=await state();assert.deepEqual(a.voices,[0,1,2,3,4]);assert.ok(a.charge>=7);checks.voiceOrder=true;
 await page.keyboard.up('Space');await wait(()=>window.qaScenario.state().beam);
 a=await state();assert.deepEqual(a.voices,[0,1,2,3,4,5]);assert.equal(a.used,true);checks.waveFire=true;states.push({phase:'fire',...a});
 await wait(()=>window.qaScenario.state().replay?.wave===true);
 a=await state();assert.equal(a.enemy[0].h,0);assert.equal(a.enemy[1].h,a.enemy[1].max);assert.equal(a.replay.id,a.enemy[0].id);assert.equal(a.replay.forced,false);
 checks.waveDamage=true;checks.waveReplay=true;states.push({phase:'waveReplay',...a});
 await wait(()=>!window.qaScenario.state().replay);checks.waveReplayEnds=true;
 // Deterministic impact fixture invokes the actual hit and replay logic.
 await page.evaluate(()=>{window.qaScenario.setup();window.qaScenario.sink();});
 a=await state();assert.ok(a.replay);assert.equal(a.replay.wave,false);assert.equal(a.replay.forced,false);checks.sinkingReplay=true;states.push({phase:'sinkingReplay',...a});
 await wait(()=>!window.qaScenario.state().replay);checks.sinkingReplayEnds=true;
 await replayOn(false);
 await page.evaluate(()=>{window.qaScenario.setup(true);window.qaScenario.sink();});
 a=await state();assert.ok(a.replay);assert.equal(a.replay.forced,true);checks.forcedReplay=true;states.push({phase:'forcedReplay',...a});
 await wait(()=>window.qaScenario.state().menu==='作戦成功');checks.finalVictory=true;
 assert.equal(errors.length,0,errors.join('\n'));console.log('Scenario checks:',JSON.stringify(checks));
}finally{
 await fs.writeFile('qa-results/scenarios.json',JSON.stringify({checks,states,errors},null,2));
 await page.screenshot({path:'qa-results/scenarios-final.png',timeout:15000}).catch(()=>{});
 await browser.close();
}
