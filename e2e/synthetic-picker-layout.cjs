'use strict';
// Disposable CI only. No live targets, credentials, or OTP values.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:44180';
assert.equal(process.env.CP_PICKER_ORIGIN, origin);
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
  assert.equal((await clickResponse(page,'resumeSaveContacts',auth+'registration-start')).status(),201);
  for (const [field,route] of [['Email','email'],['Phone','phone']]) {
    const verified=page.waitForResponse(r=>r.url()===origin+auth+'verify-'+route+'-otp'&&r.request().method()==='POST');
    assert.ok((await clickResponse(page,'resumeSend'+field,auth+'send-'+route+'-otp')).ok());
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
async function fixtureLookup(page) {
  await page.evaluate(()=>{
    const adapter=window.CampusPoolQAPuneAddress;
    if(typeof adapter?.lookup!=='function') throw Error('Missing QA address adapter');
    window.__pickerFixture = {resolve:null,reject:null};
    adapter.lookup=()=>new Promise((resolve,reject)=>{
      Object.assign(window.__pickerFixture,{resolve,reject});
    });
  });
}
const resolveLookup = (page,result) => page.evaluate(
  value=>value==='__temporary__'
    ? window.__pickerFixture.reject(Error('Synthetic temporary unavailability'))
    : window.__pickerFixture.resolve(value),result
);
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
    p.setDefaultTimeout(18000);
    assert.equal((await p.goto(origin+'/',{waitUntil:'domcontentloaded'})).status(),200);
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
    await fixtureLookup(p);
    // The initial Pune map center is not a mapped landmark. The control
    // selects it through the same callback used when selecting a map point.
    await q(p,'mobilityMapCentre').click();
    await text(p,'mobilitySelectedPlace','Finding address');
    assert.equal(await confirm.isEnabled(),true);
    await q(p,'mobilityMapToggle').click();
    await resolveLookup(p,'Fictional long test address for a named study place beside the university perimeter, Loni Kalbhor, Pune');
    await text(p,'mobilitySelectedPlace','Fictional long test address');
    assert.equal(await review.isVisible(),true);
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'long address wraps');
    await q(p,'mobilityCancelPlace').click();
    await focus(p,'mobilityPickDropoff');
    assert.deepEqual(await point(p,'Pickup'),pickup);
    assert.equal(await q(p,'mobilityDropoffLat').inputValue(),'');
    assert.equal(await review.isVisible(),false);

    for(const [result,expected] of [
      ['', 'No mapped address at this point'],
      ['__temporary__', 'Address temporarily unavailable']
    ]){
      await q(p,'mobilityPickDropoff').click();
      await q(p,'mobilityMapCentre').click();
      await text(p,'mobilitySelectedPlace','Finding address');
      await resolveLookup(p,result);
      await text(p,'mobilitySelectedPlace',expected);
      assert.equal(await confirm.isEnabled(),true);
      await q(p,'mobilityCancelPlace').click();
    }
    await q(p,'mobilityPickDropoff').click();
    await q(p,'mobilityMapCentre').click();
    await text(p,'mobilitySelectedPlace','Finding address');
    await query.fill('Pune station');
    await q(p,'mobilityPlaceResults').getByRole('button',{name:/Pune Railway Station/}).click();
    await resolveLookup(p,'Fictional stale address');
    assert.match(await label.innerText(),/Pune Railway Station/);
    await confirm.click();
    await text(p,'mobilityDropoffSummary','Pune Railway Station');
    assert.deepEqual(await point(p,'Pickup'),pickup);
    const dropoff=await point(p,'Dropoff');
    assert.deepEqual(dropoff,{lat:18.52976,lon:73.872408});
    console.log('PASS address loading and completion while minimized, long/empty/error states, stale lookup, cancel, and independent endpoints');

    await q(p,'mobilityOneHour').click();
    const saved=await clickResponse(p,'mobilityCreate','/api/mobility/intents');
    assert.ok(saved.ok(),'private fictional request saved');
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
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS exact save payload, reload readback and cleanup; no off-origin browser requests');
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
