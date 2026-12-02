'use strict';
// Runs actual rider HTML and Leaflet in Chromium, with loopback app mocks.
// Route guards block every nonlocal request except synthetic responses.
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,firefox,expect}=require('@playwright/test');
const engine=process.env.MOBILITY_BROWSER||'chromium';
if(!['chromium','firefox'].includes(engine))throw Error('Choose MOBILITY_BROWSER=chromium or firefox');
const {mockRiderMap,chooseDefaultMapPoints}=require('./mobility-map-fixture.cjs');

const root=path.join(__dirname,'..');
const observed=[];
const staticFiles=new Map([
  ['/',['index.html','text/html']],['/mobility-ui.js',['mobility-ui.js','application/javascript']],['/campuspool.css',['campuspool.css','text/css']]
]);
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(staticFiles.has(url.pathname)){
    const [file,type]=staticFiles.get(url.pathname);res.setHeader('content-type',type);
    res.end(fs.readFileSync(path.join(root,file)));return;
  }
  res.setHeader('content-type','application/json');
  if(url.pathname==='/api/auth/me'){
    res.end(JSON.stringify({user:{id:'fixture-id',name:'Synthetic Rider',isVerified:true},csrfToken:'a'.repeat(64)}));return;
  }
  if(url.pathname==='/api/mobility/intent'){res.end('{"intent":null}');return;}
  if(url.pathname==='/api/mobility/intents'&&req.method==='POST'){
    let data='';req.on('data',chunk=>data+=chunk);
    req.on('end',()=>{observed.push({body:JSON.parse(data),path:url.pathname});res.statusCode=201;
      res.end(JSON.stringify({intent:{intentId:'00000000-0000-4000-8000-000000000000',...JSON.parse(data)}}));});
    return;
  }
  if(req.method==='POST')observed.push({path:url.pathname});
  if(/\/api\/(bookings|places\/(?:autocomplete|details))/.test(url.pathname))observed.push({path:url.pathname});
  res.end('{}');
});
const choose=(page,kind)=>page.getByRole('button',{name:new RegExp('^(Choose|Edit) '+kind+'$')}).click();
const ready=page=>expect(page.locator('#mobilityPositionTools')).toBeVisible();
const nudge=(page,dir)=>page.getByRole('button',{name:'Move pin '+dir}).click();
const confirm=(page,kind)=>page.getByRole('button',{name:'Confirm '+kind}).click();
const marker=(page,name)=>page.evaluate(name=>{
  let point=null;window.testRiderMap.eachLayer(layer=>{
    if(layer.options?.icon?.options?.html===name){
      const {lat,lng}=layer.getLatLng();point={lat,lon:lng};
    }
  });return point;
},name);
async function open(browser,port,width,height=850){
  const isMobile=engine==='chromium'&&width<500;
  const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block',isMobile,hasTouch:isMobile});
  await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:'+port+'/')?
    route.continue():route.abort());
  await mockRiderMap(page);
  await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'domcontentloaded'});
  await expect(page.locator('#mobilityIntentPanel')).toBeVisible();
  await page.evaluate(()=>{
    window.L.Map.addInitHook(function(){if(this.getContainer().id==='mobilityMap')window.testRiderMap=this;});
  });
  return page;
}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  const browser=await (engine==='firefox'?firefox:chromium).launch({headless:true});
  console.log('Browser:',engine,browser.version());
  try{
    for(const width of [390,1200]){
      const page=await open(browser,port,width);
      try{await chooseDefaultMapPoints(page);}
      catch(error){
        console.error('Picker at failure:',await page.locator('#mobilityMapNotice').innerText());
        throw error;
      }
      await expect(page.locator('#mobilityCreate')).toBeEnabled();
      await expect(page.locator('html')).toBeVisible();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
      await choose(page,'pickup');await ready(page);
      const pickup=await marker(page,'A');
      assert.ok(pickup&&Math.abs(pickup.lat-18.512)<.003&&Math.abs(pickup.lon-73.925)<.003,JSON.stringify(pickup));
      await page.getByRole('button',{name:'Cancel edit'}).click();
      await choose(page,'drop-off');await ready(page);
      const original=await marker(page,'B');
      assert.ok(original&&Math.abs(original.lat-18.467)<.003&&Math.abs(original.lon-74.019)<.003,JSON.stringify(original));
      await page.setViewportSize({width:width===390?1050:390,height:720});
      await ready(page);
      assert.deepEqual(await marker(page,'B'),original);
      const z=await page.evaluate(()=>window.testRiderMap.getZoom());
      await page.locator('#mobilityMap').getByRole('button',{name:'Zoom out'}).click();
      await page.waitForFunction(zoom=>window.testRiderMap.getZoom()===zoom,z-1,{timeout:6000});
      await ready(page);
      assert.deepEqual(await marker(page,'B'),original);
      await page.locator('#mobilityMap').focus();
      await page.keyboard.press('ArrowDown');await ready(page);
      assert.notDeepEqual(await marker(page,'B'),original);
      await nudge(page,'east');await ready(page);
      assert.notDeepEqual(await marker(page,'B'),original);
      await expect(page.locator('#mobilityCreate')).toBeDisabled();
      await page.getByRole('button',{name:'Cancel edit'}).click();
      assert.equal(observed.filter(x=>x.path==='/api/mobility/intents').length,width===390?0:1);
      await choose(page,'drop-off');await ready(page);
      assert.deepEqual(await marker(page,'B'),original);
      await page.getByRole('button',{name:'Cancel edit'}).click();
      const now=Date.now();
      for(const [id,offset] of [['Earliest',1],['Latest',2]]){
        await page.locator('#mobility'+id).fill(new Date(now+offset*3600000).toISOString().slice(0,16));
      }
      await page.locator('#mobilityCreate').click();
      await expect(page.locator('#mobilityActive')).toBeVisible();
      const relevant=observed.filter(x=>x.path==='/api/mobility/intents');
      assert.equal(relevant.length,width===390?1:2);
      assert.deepEqual(relevant.at(-1).body.pickup,pickup);
      assert.deepEqual(relevant.at(-1).body.dropoff,original);
      assert.ok(!await page.evaluate(({lat,lon})=>JSON.stringify({...localStorage,...sessionStorage}).includes(String(lat))||
        location.href.includes(String(lon)),pickup));
      console.log('PASS', width,'A/B, resize and zoom preserve, keyboard+tap move, Cancel restores exact request payload, one mock save, no overflow');
      await page.close();
    }
    const page=await open(browser,port,390);
    const pattern='https://tile.openstreetmap.org/**',failTile=route=>route.abort();
    await page.route(pattern,failTile);
    await choose(page,'pickup');
    await expect(page.getByRole('button',{name:'Retry map'})).toBeVisible();
    await page.locator('#mobilityManualPickup').getByLabel('Pickup latitude').fill('40');
    await page.locator('#mobilityManualPickup').getByLabel('Pickup longitude').fill('73.925');
    await expect(page.getByRole('button',{name:'Confirm pickup'})).toBeDisabled();
    await page.locator('#mobilityManualPickup').getByLabel('Pickup latitude').fill('18.512');
    await confirm(page,'pickup');
    await choose(page,'drop-off');
    await expect(page.locator('#mobilityMapNotice')).toContainText('Drop-off must be chosen on a working map');
    await expect(page.locator('#mobilityManualPickup')).toBeHidden();
    await expect(page.locator('#mobilityConfirmPoint')).toBeDisabled();
    await expect(page.locator('#mobilityCreate')).toBeDisabled();
    assert.equal(await page.locator('#mobilityDropoffLat, #mobilityDropoffLon').count(),0);
    await page.unroute(pattern,failTile);
    await page.getByRole('button',{name:'Retry map'}).click();await ready(page);
    await nudge(page,'east');await confirm(page,'drop-off');
    await expect(page.locator('#mobilityPickupSummary')).toContainText('Confirmed');
    await page.evaluate(()=>window.dispatchEvent(new Event('campuspool:session-changed')));
    await expect(page.locator('#mobilityPickupSummary')).toHaveText('Not confirmed');
    await expect(page.locator('#mobilityDropoffSummary')).toHaveText('Not confirmed');
    assert.deepEqual(observed.map(x=>x.path),['/api/mobility/intents','/api/mobility/intents']);
    console.log('PASS tile outage pickup-only fallback, drop-off blocked, retry, session reset, no booking/address requests');
  }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
