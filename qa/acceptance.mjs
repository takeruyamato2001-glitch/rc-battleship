import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const base='http://127.0.0.1:8000/',results=[];
await fs.mkdir('qa-results',{recursive:true});
const fixture="\nwindow.qaRelease=()=>{const report=window.rcPerf.report();return ({left:left.slice(),right:right.slice(),speed:player().s,aim,paused,auto,swap,zoom,cz,charge,held,quality,difficulty,aoEnabled,version:report.version,frames:report.samples,renderer:window.THREE?'Three.js':'Legacy',mainStats:main.perfStats?.()??null});};\n";
async function test(name,opts,exercise){
 const context=await browser.newContext(opts.context||{viewport:{width:960,height:540},deviceScaleFactor:1});
 const page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(String(e)));page.on('crash',()=>errors.push('Page crashed'));
 await page.addInitScript(p=>{
  for(const [k,v] of Object.entries(p))if(localStorage.getItem(k)===null)localStorage.setItem(k,v);
  window.qaLosses=[];document.addEventListener('webglcontextlost',e=>window.qaLosses.push(e.target.id),true);
 },{'rc-quality':opts.quality,'rc-ao':'on','rc-difficulty':opts.difficulty||'NORMAL','rc-replay':'on'});
 await page.route('**/game.js*',async route=>{const response=await route.fetch();assert.ok(response.ok());await route.fulfill({response,body:(await response.text())+fixture});});
 if(opts.fallback)await page.route('https://cdn.jsdelivr.net/**',route=>route.abort());
 const state=()=>page.evaluate(()=>window.qaRelease());
 const wait=fn=>page.waitForFunction(fn,undefined,{timeout:120000,polling:100});
 try{
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.locator('#start:enabled').waitFor({timeout:180000});
  await page.locator('#start').click();
  await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
  await wait(()=>window.qaRelease&&window.qaRelease().frames>5);
  const a=await state();assert.equal(a.version,'1.0.0-rc.2');assert.equal(a.quality,opts.quality);assert.equal(a.difficulty,opts.difficulty||'NORMAL');
  assert.equal(a.renderer,opts.fallback?'Legacy':'Three.js');assert.equal(await page.locator('#quality').inputValue(),opts.quality);
  assert.match(await page.locator('#versionLabel').textContent(),/Ver\.1\.0 RC2/);
  if(!opts.fallback)assert.ok(a.mainStats?.calls>0,'Renderer did not draw');
  const dimensions=await page.evaluate(()=>['main','monitor'].map(id=>{const el=document.getElementById(id);return {width:el.width,height:el.height};}));
  assert.ok(dimensions.every(x=>x.width>0&&x.height>0),'Invalid canvas size');
  if(exercise)await exercise({page,state,wait,context});
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.qaLosses),[]);
  results.push({name,pass:true,quality:a.quality,difficulty:a.difficulty,renderer:a.renderer,dimensions});
  await page.screenshot({path:'qa-results/acceptance-'+name+'.png',timeout:20000});
  console.log('Acceptance passed:',name);
 }catch(e){results.push({name,pass:false,error:String(e),errors});throw e;}
 finally{await context.close();}
}
try{
 for(const [quality,difficulty] of [['LOW','EASY'],['MEDIUM','NORMAL'],['HIGH','HARD'],['ULTRA','NORMAL'],['PHOTOREAL','NORMAL']]){
  await test('desktop-'+quality,{quality,difficulty},quality==='HIGH'?async({page,state,wait})=>{
   const initial=await state();
   await page.locator('#zoom').click();assert.equal((await state()).zoom,2);
   await page.locator('#zoom').click();assert.equal((await state()).zoom,4);
   await page.locator('#zoom').click();assert.equal((await state()).zoom,1);
   await page.locator('#cz').click();assert.equal((await state()).cz,4);
   await page.locator('#cam').click();assert.equal((await state()).swap,true);
   await page.locator('#cam').click();assert.equal((await state()).swap,false);
   await page.keyboard.press('f');assert.notEqual((await state()).auto,initial.auto);
   await page.keyboard.press('f');assert.equal((await state()).auto,initial.auto);
   await page.locator('#aoToggle').click();assert.equal((await state()).aoEnabled,false);
   await page.locator('#replayToggle').click();assert.equal(await page.locator('#replayToggle').getAttribute('aria-pressed'),'false');
   assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('rc-ao'),localStorage.getItem('rc-replay'),localStorage.getItem('rc-difficulty')]),['off','off','HARD']);
   await page.keyboard.press('p');await page.locator('#resume').waitFor();await page.locator('#againDifficulty').selectOption('EASY');await page.locator('#again').click();await wait(()=>!window.qaRelease().paused&&window.qaRelease().frames>5);assert.equal((await state()).difficulty,'EASY');
   await page.reload({waitUntil:'domcontentloaded'});await page.locator('#start:enabled').waitFor({timeout:180000});
   assert.equal(await page.locator('#difficulty').inputValue(),'EASY');assert.equal(await page.locator('#aoToggle').getAttribute('aria-pressed'),'false');assert.equal(await page.locator('#replayToggle').getAttribute('aria-pressed'),'false');
  }:null);
 }
 await test('mobile-HIGH',{quality:'HIGH',context:{viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true}},async({page,state,wait,context})=>{
  const cdp=await context.newCDPSession(page);
  const center=async id=>{const r=await page.locator('#'+id).boundingBox();assert.ok(r);return {x:r.x+r.width/2,y:r.y+r.height/2};};
  const send=(type,touchPoints=[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  const l=await center('left'),r=await center('right');
  await send('touchStart',[{...l,id:1}]);await send('touchMove',[{x:l.x,y:l.y-30,id:1}]);
  await wait(()=>window.qaRelease().left[1]<-.5);await wait(()=>window.qaRelease().speed>.01);
  await send('touchEnd');await wait(()=>window.qaRelease().left.every(x=>x===0));
  await send('touchStart',[{...r,id:2}]);await send('touchMove',[{x:r.x+30,y:r.y,id:2}]);
  await wait(()=>window.qaRelease().right[0]>.5);
  await send('touchCancel');await wait(()=>window.qaRelease().right.every(x=>x===0));
  await send('touchStart',[{...l,id:3}]);await send('touchMove',[{x:l.x,y:l.y-25,id:3}]);
  await wait(()=>window.qaRelease().left[1]<-.5);
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await wait(()=>window.qaRelease().left.every(x=>x===0));
  await send('touchMove',[{x:l.x,y:l.y-32,id:3}]);assert.deepEqual((await state()).left,[0,0]);await send('touchEnd');
  await page.locator('#auto').tap();assert.equal((await state()).auto,true);
  await page.locator('#auto').tap();assert.equal((await state()).auto,false);
  await page.locator('#fire').tap();await wait(()=>!window.qaRelease().held);
 });
 await test('legacy-LOW',{quality:'LOW',fallback:true});
 // Verify a script network failure presents a recoverable start menu instead of a disabled button.
 const page=await browser.newPage();try{
  await page.route('**/game.js*',route=>route.abort());await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.locator('#start:enabled').waitFor({timeout:30000});assert.match(await page.locator('#start').textContent(),/起動エラー/);results.push({name:'script-load-failure',pass:true});
 }finally{await page.close();}
}finally{await fs.writeFile('qa-results/acceptance.json',JSON.stringify(results,null,2));await browser.close();}
