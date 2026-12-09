'use strict';
// Local test only; never copied into the hosted container.
const assert=require('node:assert/strict');
const {chromium,expect}=require('@playwright/test');
const {chooseDefaultMapPoints}=require('../../e2e/mobility-map-fixture.cjs');
const origin=new URL(process.env.CP_QA_SMOKE_ORIGIN||'http://127.0.0.1:4180');
if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/')throw Error('Local smoke only');
const authRoute='/api/auth/';
async function open(browser,width) {
  const ctx=await browser.newContext({viewport:{width,height:850},timezoneId:'UTC'});
  const page=await ctx.newPage();page.setDefaultTimeout(14000);
  // Observe actual requests; no Playwright routes, substitution or blocking.
  const external=[],assets=[];
  page.on('request',r=>{const u=new URL(r.url());if((u.protocol==='http:'||u.protocol==='https:')&&u.origin!==origin.origin)external.push(u.origin);});
  page.on('response',r=>{const u=new URL(r.url());if(u.origin===origin.origin&&u.pathname.startsWith('/__qa/'))assets.push([u.pathname,r.status()]);});
  const r=await page.goto(origin.origin+'/',{waitUntil:'domcontentloaded'});
  assert.equal(r.status(),200);
  assert.equal(await r.headerValue('www-authenticate'),null);
  assert.match(await r.headerValue('permissions-policy'),/geolocation=\(\)/);
  assert.match(await r.headerValue('content-security-policy'),/connect-src 'self'/);
  await expect(page.getByLabel('CampusPool QA mode')).toContainText('Fictional records only');
  const locationAllowed=await page.evaluate(async()=> (await navigator.permissions.query({name:'geolocation'})).state);
  assert.equal(locationAllowed,'denied');
  return {ctx,page,external,assets};
}
async function call(page,route,body){
  return page.evaluate(async({route,body})=>{const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json','X-Registration-Request':'1'},body:JSON.stringify(body)});return {status:r.status,hasCode:r.headers.has('X-CampusPool-QA-Code')};},{route,body});
}
async function click(page,id,route,status){
  const [response]=await Promise.all([page.waitForResponse(r=>r.url()===origin.origin+authRoute+route&&r.request().method()==='POST'),page.locator('#'+id).click()]);
  assert.equal(response.status(),status,route);
  await expect(page.locator('#resumeRegistrationView')).toHaveAttribute('aria-busy','false');
  return response.json();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CP_QA_CHROMIUM||undefined,args:['--disable-background-networking','--disable-sync','--disable-component-update','--no-pings']});
  try{
    const a=await open(browser,390),b=await open(browser,1200);
    const own=await a.page.evaluate(()=>fetch('/__qa/identity').then(r=>r.json()));
    const other=await b.page.evaluate(()=>fetch('/__qa/identity').then(r=>r.json()));
    assert.notEqual(own.email,other.email);assert.notEqual(own.phone,other.phone);
    console.log('PASS fresh browsers got distinct fictional cases with no WWW-Authenticate challenge');
    const cross=await call(b.page,authRoute+'registration-start',own);
    assert.deepEqual(cross,{status:403,hasCode:false});
    const forbidden=await b.ctx.request.post(origin.origin+'/__qa/forget-app-session',{headers:{Origin:'https://cross-origin.invalid'}});
    assert.equal(forbidden.status(),403);
    console.log('PASS cross-browser contact and cross-origin mutation rejected');
    const page=a.page;
    await page.locator('#welcomeRegisterBtn').click();
    await page.getByRole('button',{name:'Use my fictional contact'}).click();
    await expect(page.locator('#resumeEmail')).toHaveValue(own.email);
    await expect(page.locator('#resumePhone')).toHaveValue(own.phone);
    await click(page,'resumeSaveContacts','registration-start',201);
    await click(page,'resumeSendEmail','send-email-otp',200);
    await expect(page.locator('#resumeEmailCode')).toHaveValue(/^[0-9]{6}$/);
    const code=await page.locator('#resumeEmailCode').inputValue();
    await page.locator('#resumeEmailCode').fill(code==='100000'?'100001':'100000');
    assert.equal((await click(page,'resumeVerifyEmail','verify-email-otp',400)).error,'INVALID_OTP');
    await page.locator('#resumeEmailCode').fill(code);
    assert.equal((await click(page,'resumeVerifyEmail','verify-email-otp',200)).registration.emailVerified,true);
    await expect(page.locator('#resumeFinalize')).toBeDisabled();
    const pre=await page.evaluate(async()=> (await fetch('/api/auth/me')).status);
    assert.equal(pre,401);
    console.log('PASS own fake email auto-filled; wrong code refused; partial account still locked');
    await click(page,'resumeSendPhone','send-phone-otp',200);
    await expect(page.locator('#resumePhoneCode')).toHaveValue(/^[0-9]{6}$/);
    assert.equal((await click(page,'resumeVerifyPhone','verify-phone-otp',200)).registration.phoneVerified,true);
    await page.locator('#resumeName').fill('Synthetic QA Student');
    await click(page,'resumeFinalize','register',201);
    const got=await page.evaluate(async()=> (await fetch('/api/auth/me')).status);
    assert.equal(got,200);
    assert.equal((await b.page.evaluate(async()=> (await fetch('/api/auth/me')).status)),401);
    console.log('PASS own fake SMS auto-filled; both proofs create session; another browser is still signed out');
    await expect(page.locator('#mobilityIntentPanel')).toBeVisible();
    await chooseDefaultMapPoints(page);
    const now=Date.now();
    for(const [id,offset] of [['Earliest',1],['Latest',2]])
      await page.locator('#mobility'+id).fill(new Date(now+offset*3600000).toISOString().slice(0,16));
    const [mapResponse]=await Promise.all([page.waitForResponse(r=>r.url()===origin.origin+'/api/mobility/intents'&&r.request().method()==='POST'),page.locator('#mobilityCreate').click()]);
    assert.equal(mapResponse.status(),201);
    await expect(page.locator('#mobilityActive')).toBeVisible();
    console.log('PASS verified QA student saved pickup/drop-off to disposable PostGIS through actual app API');
    assert.ok(a.assets.some(([p,s])=>p.endsWith('/leaflet/leaflet.js')&&s===200));
    assert.ok(a.assets.some(([p,s])=>p.endsWith('/leaflet/leaflet.css')&&s===200));
    assert.ok(a.assets.some(([p,s])=>p.startsWith('/__qa/tiles/')&&s===200));
    assert.deepEqual([...a.external,...b.external],[]);
    console.log('PASS same-origin Leaflet and synthetic tiles; geolocation permission denied and no external request observed, without interception');
    await a.ctx.close();await b.ctx.close();
  }finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
