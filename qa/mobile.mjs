import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true});
const errors=[],checks={};
await fs.mkdir('qa-results',{recursive:true});
page.on('pageerror',e=>errors.push(String(e)));page.on('crash',()=>errors.push('Browser page crashed'));
await page.addInitScript(()=>{localStorage.setItem('rc-quality','HIGH');localStorage.setItem('rc-ao','on');window.__qaContextLoss=0;document.addEventListener('webglcontextlost',()=>window.__qaContextLoss++,true);});
const cdp=await page.context().newCDPSession(page);
async function point(id){const b=await page.locator(id).boundingBox();assert.ok(b,id+' not visible');assert.ok(b.x>=0&&b.y>=0&&b.x+b.width<=391&&b.y+b.height<=845,id+' clipped');return {x:b.x+b.width/2,y:b.y+b.height/2};}
async function drag(id,dx,dy){
 const p=await point(id);const touch=async(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y,id:1}]});
 await touch('touchStart',p.x,p.y);try{await touch('touchMove',p.x+dx,p.y+dy);
 await page.waitForFunction(id=>document.querySelector(id+' .knob').style.transform.includes('translate(')&&!document.querySelector(id+' .knob').style.transform.includes('translate(0px, 0px)'),id,{timeout:30000});
 if(id==='#left')await page.waitForFunction(()=>window.rcPerf.report().rows.at(-1)?.playerSpeed>.03,undefined,{timeout:60000});
 }finally{await touch('touchEnd');}
 await page.waitForFunction(id=>!document.querySelector(id+' .knob').style.transform,id,{timeout:30000});
}
try{
 await page.goto('http://127.0.0.1:8000/',{waitUntil:'domcontentloaded'});await page.locator('#start:enabled').waitFor({timeout:180000});await page.locator('#start').tap();await page.locator('#overlay').waitFor({state:'hidden',timeout:180000});
 await page.waitForFunction(()=>window.rcPerf?.report().samples>5,undefined,{timeout:120000});
 for(const id of ['#left','#right','#fire'])await point(id);checks.layout=true;
 await drag('#left',0,-30);checks.throttleTouch=true;
 await drag('#right',25,0);checks.turretTouch=true;
 await page.waitForFunction(()=>document.querySelector('#reload').value>=2.19,undefined,{timeout:120000});await page.locator('#fire').tap();await page.waitForFunction(()=>document.querySelector('#reload').value<2.15,undefined,{timeout:30000});checks.fireTouch=true;
 const before=await page.locator('#auto').textContent();await page.locator('#auto').tap();assert.notEqual(await page.locator('#auto').textContent(),before);checks.autoTouch=true;
 const data=await page.evaluate(()=>{const r=window.rcPerf.report();return {quality:r.quality,fps:r.averageFPS,ssao:r.rows.at(-1)?.mainStats?.ssao,contextLoss:window.__qaContextLoss};});
 assert.equal(data.quality,'HIGH');assert.equal(data.ssao,true);assert.ok(Number.isFinite(data.fps)&&data.fps>0);assert.equal(data.contextLoss,0);assert.equal(errors.length,0,errors.join('\n'));checks.render=data;console.log('Mobile QA:',JSON.stringify(checks));
}finally{await fs.writeFile('qa-results/mobile.json',JSON.stringify({checks,errors},null,2));await page.screenshot({path:'qa-results/mobile.png',timeout:15000}).catch(()=>{});await browser.close();}
