'use strict';
// Synthetic hosted preview retest. No production target, credentials, or OTP values.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { chromium } = require('playwright');
const origin = 'https://campuspool-qa-synthetic.onrender.com';
const approvedCss = '0c2b656ea717948e11ff39594e903bcf6a37fcae';
function blobId(bytes) {
  return crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
}
async function reportResponse(label,r) {
  if(!r){console.log(label+': no response');return null;}
  const headers=r.headers();
  const cache = Object.fromEntries(['age','cache-control','cf-cache-status','x-cache'].filter(k=>k in headers).map(k=>[k,headers[k]]));
  const bytes=await r.body();
  const shape = label.includes('document')?{picker:bytes.includes(Buffer.from('id="mobilitySelectionFooter"'))}:{};
  const receipt={status:r.status(),size:bytes.length,blob:blobId(bytes),...cache,...shape};
  console.log(label+': '+JSON.stringify(receipt));
  return receipt;
}
async function verifySyntheticSurface(p) {
  const checkout=blobId(fs.readFileSync(path.join(__dirname,'..','campuspool.css')));
  assert.equal(checkout,approvedCss,'checkout must match approved runtime');
  const health=await p.request.get(origin+'/healthz',{maxRedirects:0,timeout:12000});
  assert.equal(health.status(),200);
  const state=await health.json();
  assert.ok(state.qa===true&&state.syntheticOnly===true,'only the synthetic preview may be used');
  const cssWait=p.waitForResponse(response=>{
    const url=new URL(response.url());
    return url.origin===origin&&url.pathname==='/campuspool.css';
  },{timeout:20000}).catch(()=>null);
  const nav=await p.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:30000});
  const navState=await reportResponse('canonical document',nav);
  const cssState=await reportResponse('canonical stylesheet',await cssWait);
  if(navState?.status!==200||navState?.picker!==true||cssState?.status!==200||cssState?.blob!==approvedCss){
    // Read-only diagnostic of response variation. Never use the diagnostic URL
    // as the real acceptance surface; no signup or request follows a mismatch.
    const opts={maxRedirects:0,timeout:12000,headers:{'Cache-Control':'no-cache, no-store','Pragma':'no-cache'}};
    const salt='cp-picker-proof-'+approvedCss.slice(0,10)+'-'+Date.now();
    for(const [label,route] of [
      ['request stylesheet','/campuspool.css'],
      ['cache-busted stylesheet','/campuspool.css?proof='+salt],
      ['cache-busted document','/?proof='+salt],
      ['cache-busted picker script','/mobility-ui.js?proof='+salt]
    ]){
      try {await reportResponse(label,await p.request.get(origin+route,opts));}
      catch(error){console.log(label+' diagnostic: '+error.name);}
    }
    throw Error('No hosted test writes: canonical document and CSS do not match the published picker');
  }
  console.log('PASS HTTPS synthetic-only health and exact linked CSS blob '+approvedCss);
}
const q = (page,id) => page.locator('#'+id);
const clickResponse = async (page,id,pathname) => {
  const response = page.waitForResponse(r => r.url()===origin+pathname && r.request().method()==='POST');
  await q(page,id).click();
  return response;
};
const text = (page,id,expected) => page.waitForFunction(
  ([key, phrase]) => document.getElementById(key)?.textContent.includes(phrase), [id, expected]
);
const currentIntent = async page => {
  const r=await page.request.get(origin+'/api/mobility/intent');
  assert.equal(r.status(),200);
  return (await r.json()).intent;
};
const focus = (page,id) => page.waitForFunction(key=>document.activeElement?.id===key,id);
async function signup(page) {
  const auth='/api/auth/';
  await q(page,'welcomeRegisterBtn').click();
  await page.waitForFunction(() => {
    const email=document.getElementById('resumeEmail'), phone=document.getElementById('resumePhone');
    return email?.readOnly&&phone?.readOnly&&/^campuspoolqa-/.test(email.value)&&/^\d{10}$/.test(phone.value);
  });
  await page.getByText(/No texts or emails are sent/).waitFor({state:'visible'});
  assert.equal((await clickResponse(page,'resumeSaveContacts',auth+'registration-start')).status(),201);
  for (const [field,route] of [['Email','email'],['Phone','phone']]) {
    const verified=page.waitForResponse(r=>r.url()===origin+auth+'verify-'+route+'-otp'&&r.request().method()==='POST');
    const requested=await clickResponse(page,'resumeSend'+field,auth+'send-'+route+'-otp');
    assert.ok(requested.ok(),'synthetic send handler acknowledged');
    assert.ok('x-campuspool-qa-code' in requested.headers(),'synthetic fixture returned an automatic code');
    assert.equal((await verified).status(),200);
    if(field==='Email')await page.getByText(/Email verified/).first().waitFor({state:'visible'});
  }
  await q(page,'resumeDept').selectOption({index:1});
  assert.equal((await clickResponse(page,'resumeFinalize',auth+'register')).status(),201);
  await q(page,'authModal').waitFor({state:'hidden'});
  await q(page,'tabFindRides').click();
  await q(page,'mobilityIntentPanel').waitFor({state:'visible'});
}
async function screenshot(page,name) {
  const output=process.env.CP_PICKER_ARTIFACTS;
  if(!output)return;
  fs.mkdirSync(output,{recursive:true});
  // Only the picker: no profile, signup fields or account identifiers.
  await page.locator('.cp-atlas-grid').screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
}
async function layout(page,width) {
  await page.setViewportSize({width,height:width>500?900:680});
  await q(page,'mobilityMap').waitFor({state:'visible'});
  const get = id=>q(page,id).boundingBox();
  const [search,map,review,pick,drop] = await Promise.all([
    get('mobilityPlaceQuery'),get('mobilityMap'),get('mobilitySelectionFooter'),get('mobilityPickPickup'),get('mobilityPickDropoff')
  ]);
  assert.ok(search&&map&&review&&pick&&drop,'picker controls are visible');
  assert.ok(pick.height>=36&&drop.height>=36);
  if(width<=450) {
    assert.ok(search.y+search.height<map.y,'search comes before the map');
    assert.ok(map.y+map.height<=review.y,'review follows the map');
    assert.ok(map.height>=170&&map.height<=240,'compact picker: '+map.height+'px at '+width+'px');
    assert.ok(Math.abs(pick.y-drop.y)<8,'endpoints on one row with short labels');
    const contained = await page.locator('.cp-atlas-grid').evaluate(
      grid=>grid.scrollWidth<=grid.clientWidth+2 && grid.getBoundingClientRect().right<=innerWidth+1
    );
    assert.ok(contained,'picker has no horizontal overflow');
  } else {
    assert.ok(search.x+search.width<=map.x&&review.x+review.width<=map.x,'desktop map is alongside the controls');
  }
}
const point = async (p,prefix) => ({
  lat: Number(await q(p,'mobility'+prefix+'Lat').inputValue()),
  lon: Number(await q(p,'mobility'+prefix+'Lon').inputValue())
});
async function main(){
  const browser=await chromium.launch({headless:true});
  try {
    const context=await browser.newContext({viewport:{width:390,height:680},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    const external=[], errors=[];
    await context.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(/^https?:$/.test(u.protocol)&&u.origin!==origin){external.push(u.origin);return route.abort();}
      return route.continue();
    });
    const p=await context.newPage();
    p.on('pageerror',error=>errors.push(error.name));
    p.setDefaultTimeout(30000);
    await verifySyntheticSurface(p);
    await signup(p);
    const pick=q(p,'mobilityPickPickup'), query=q(p,'mobilityPlaceQuery'), map=q(p,'mobilityMap');
    const label=q(p,'mobilitySelectedPlace'), review=q(p,'mobilitySelectionFooter'), confirm=q(p,'mobilityConfirmPlace');
    assert.equal(await review.isVisible(),false);
    await pick.click();
    await layout(p,390);
    await layout(p,360);
    await layout(p,1280);
    await screenshot(p,'1280-picker');
    await layout(p,390);
    const compact=(await map.boundingBox()).height;
    await q(p,'mobilityMapExpand').click();
    const expanded=(await map.boundingBox()).height;
    assert.ok(expanded>=compact+60,'expanded map has meaningful extra room');
    await q(p,'mobilityMapExpand').click();
    assert.equal((await map.boundingBox()).height,compact);
    assert.equal(await p.locator('[data-mobility-direction]').count(),0);
    assert.equal(await confirm.isEnabled(),false);
    await pick.focus();
    await p.keyboard.press('Tab');
    await focus(p,'mobilityPickDropoff');
    await p.keyboard.press('Tab');
    await focus(p,'mobilityPlaceQuery');
    await query.pressSequentially('NoSuchLandmarkQAX');
    await text(p,'mobilityPlaceResults','No mapped results');
    await query.fill('Loni station');
    await q(p,'mobilityPlaceResults').getByRole('button',{name:/Loni Railway Station/}).click();
    await focus(p,'mobilityConfirmPlace');
    await text(p,'mobilitySelectedPlace','Loni Railway Station');
    assert.equal(await confirm.isEnabled(),true);
    await screenshot(p,'390-compact-picker');
    await q(p,'mobilityMapToggle').click();
    assert.equal(await map.isVisible(),false);
    assert.equal(await review.isVisible(),true);
    assert.match(await label.innerText(),/Loni Railway Station/);
    await screenshot(p,'390-minimized-address');
    await confirm.click();
    await focus(p,'mobilityPickPickup');
    assert.equal(await review.isVisible(),false);
    await text(p,'mobilityPickupSummary','Loni Railway Station');
    const pickup=await point(p,'Pickup');
    assert.deepEqual(pickup,{lat:18.490848,lon:74.02081});
    console.log('PASS 360px/390px/desktop layout and keyboard order; search, minimize, confirm and focus return');

    await q(p,'mobilityPickDropoff').click();
    await q(p,'mobilityMapCentre').click();
    await p.waitForFunction(() => {
      const address=document.getElementById('mobilitySelectedPlace')?.textContent||'';
      return (/^Near /).test(address)||address==='No mapped address at this point';
    });
    assert.equal(await confirm.isEnabled(),true);
    const mapAddress=await label.innerText();
    await q(p,'mobilityMapToggle').click();
    assert.equal(await map.isVisible(),false);
    assert.equal(await label.innerText(),mapAddress);
    await q(p,'mobilityCancelPlace').click();
    await focus(p,'mobilityPickDropoff');
    assert.deepEqual(await point(p,'Pickup'),pickup);
    assert.equal(await q(p,'mobilityDropoffLat').inputValue(),'');
    await q(p,'mobilityPickDropoff').click();
    await query.fill('Pune station');
    await q(p,'mobilityPlaceResults').getByRole('button',{name:/Pune Railway Station/}).click();
    assert.match(await label.innerText(),/Pune Railway Station/);
    await confirm.click();
    await text(p,'mobilityDropoffSummary','Pune Railway Station');
    assert.deepEqual(await point(p,'Pickup'),pickup);
    const dropoff=await point(p,'Dropoff');
    assert.deepEqual(dropoff,{lat:18.52976,lon:73.872408});
    console.log('PASS actual hosted map selection, label stays visible when minimized, cancel leaves pickup unchanged, and both exact landmark endpoints confirm');

    await q(p,'mobilityOneHour').click();
    const saved=await clickResponse(p,'mobilityCreate','/api/mobility/intents');
    assert.ok(saved.ok(),'private fictional request saved');
    let cancelled=false;
    try {
    const payload=saved.request().postDataJSON();
    assert.deepEqual(payload.pickup,pickup);
    assert.deepEqual(payload.dropoff,dropoff);
    const record=(await saved.json()).intent;
    assert.ok(record?.intentId);
    await q(p,'mobilityActive').waitFor({state:'visible'});
    const readback=await currentIntent(p);
    assert.equal(readback.intentId,record.intentId);
    await p.reload({waitUntil:'domcontentloaded'});
    await q(p,'mobilityActive').waitFor({state:'visible'});
    assert.deepEqual(await currentIntent(p),readback);
    assert.ok((await clickResponse(p,'mobilityCancel','/api/mobility/intents/cancel')).ok());
    assert.equal(await currentIntent(p),null);
    cancelled=true;
    } finally {
      // The only writable fixture is the request from this new QA session.
      // Clean it through the actual UI if an intermediate assertion failed.
      if(!cancelled){
        await p.reload({waitUntil:'domcontentloaded'});
        const left=await currentIntent(p);
        if(left){
          await q(p,'mobilityCancel').waitFor({state:'visible'});
          assert.ok((await clickResponse(p,'mobilityCancel','/api/mobility/intents/cancel')).ok());
          assert.equal(await currentIntent(p),null);
        }
      }
    }
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS exact save payload, reload readback and cleanup; no off-origin browser requests');
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
