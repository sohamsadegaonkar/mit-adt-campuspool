'use strict';
// Approved synthetic runner only: no credentials, OTP logging, or hosted target.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const root = new URL(process.env.CP_SIGNUP_ORIGIN || 'http://not-a-target.invalid');
assert.equal(root.origin, 'http://127.0.0.1:44180');
assert.equal(root.href, root.origin+'/');
const origin = root.origin;
const auth = route => origin+'/api/auth/'+route;
const open = async (browser,width) => {
  const ctx = await browser.newContext({viewport:{width,height:855},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
  const requests = [], external = [];
  await ctx.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if ((url.protocol==='http:'||url.protocol==='https:')&&url.origin!==origin) {
      external.push(url.origin); await route.abort(); return;
    }
    await route.continue();
  });
  const page=await ctx.newPage();
  page.on('request', req=>{if(req.method()==='POST') requests.push(new URL(req.url()).pathname);});
  page.setDefaultTimeout(13000);
  assert.equal((await page.goto(root.href,{waitUntil:'domcontentloaded'})).status(),200);
  assert.equal(await page.getByText('Start test signup',{exact:true}).count(),0);
  assert.equal(await page.locator('#cpQaBanner').count(),0);
  return {ctx,page,requests,external};
};
const q=(p,id)=>p.locator('#'+id);
const count=(b,r)=>b.requests.filter(p=>p==='/api/auth/'+r).length;
async function clickAndWait(page,id,route){
  const response = page.waitForResponse(r=>r.url()===auth(route)&&r.request().method()==='POST');
  await q(page,id).click();
  return await response;
}
async function waitForm(page){
  await q(page,'resumeEmail').waitFor({state:'visible'});
  // Check only formats; never echo the assigned identifiers.
  await page.waitForFunction(()=>{
    const e=document.getElementById('resumeEmail'),p=document.getElementById('resumePhone');
    return e?.readOnly&&p?.readOnly&&/^campuspoolqa-/.test(e.value)&&/^\d{10}$/.test(p.value);
  });
}
async function session(page,expected){
  assert.equal((await page.request.get(auth('me'))).status(),expected);
}
async function simulateNoCodeAndCooldown(browser){
  const b=await open(browser,390), p=b.page;
  await q(p,'welcomeExploreGuestBtn').click();
  await q(p,'headerLoginBtn').click();
  await p.waitForFunction(()=>/^campuspoolqa-/.test(document.getElementById('inputLoginIdentifier').value));
  await p.route(auth('login-request'), r=>r.fulfill({status:200,json:{success:true,resendAfterSeconds:30,message:'If eligible, a code is sent.'}}),{times:1});
  assert.equal((await clickAndWait(p,'proceedToLoginOtpBtn','login-request')).status(),200);
  await p.getByText(/No code is ready/).waitFor();
  assert.equal(count(b,'verify-email-otp'),0);
  await session(p,401);
  await q(p,'closeAuthModalBtn').click();
  await q(p,'headerLoginBtn').click();
  await p.route(auth('login-request'), r=>r.fulfill({status:429,headers:{'Retry-After':'25'},json:{error:'RATE_LIMITED',message:'Please wait 25 seconds and try again.',retryAfter:25}}),{times:1});
  assert.equal((await clickAndWait(p,'proceedToLoginOtpBtn','login-request')).status(),429);
  await q(p,'loginIdentifierError').waitFor({state:'visible'});
  assert.match(await q(p,'loginIdentifierError').innerText(),/Please wait 25 seconds/);
  await q(p,'proceedToLoginOtpBtn').click();
  await p.waitForFunction(()=>/Please wait/.test(document.getElementById('cpPreviewStatus')?.textContent||''));
  assert.equal(count(b,'login-request'),2);
  assert.equal(count(b,'verify-email-otp'),0);
  assert.deepEqual(b.external,[]);
  await b.ctx.close();
  console.log('PASS missing-code success and controlled 429 show guidance with no verification or resend');
}
async function actualSignupAndReturn(browser){
  const b=await open(browser,390),p=b.page;
  await q(p,'welcomeRegisterBtn').click();
  await waitForm(p);
  assert.equal(await p.getByText(/No texts or emails are sent/).count(),1);
  await q(p,'tabAuthSignIn').click();
  await q(p,'switchToRegisterLink').click();
  await waitForm(p);
  await q(p,'closeAuthModalBtn').click();
  await q(p,'headerLoginBtn').click();
  await q(p,'switchToRegisterLink').click();
  await waitForm(p);
  assert.equal((await clickAndWait(p,'resumeSaveContacts','registration-start')).status(),201);

  const sendAt=Date.now();
  const email=p.waitForResponse(r=>r.url()===auth('verify-email-otp')&&r.request().method()==='POST');
  const emailRequest=await clickAndWait(p,'resumeSendEmail','send-email-otp');
  assert.ok(emailRequest.ok());
  const emailMeta=await emailRequest.json();
  assert.equal((await email).status(),200);
  await p.getByText(/Email verified/).first().waitFor();
  assert.equal(count(b,'send-email-otp'),1);
  assert.equal(count(b,'verify-email-otp'),1);
  await session(p,401);
  const phone=p.waitForResponse(r=>r.url()===auth('verify-phone-otp')&&r.request().method()==='POST');
  assert.ok((await clickAndWait(p,'resumeSendPhone','send-phone-otp')).ok());
  assert.equal((await phone).status(),200);
  await q(p,'resumeDept').selectOption({index:1});
  assert.equal((await clickAndWait(p,'resumeFinalize','register')).status(),201);
  await q(p,'authModal').waitFor({state:'hidden'});
  assert.equal(count(b,'send-phone-otp'),1);
  assert.equal(count(b,'verify-phone-otp'),1);
  await session(p,200);
  console.log('PASS normal mobile signup restores both fields, verifies each fictional contact once, and activates only after both');

  assert.ok((await clickAndWait(p,'headerLogoutBtn','logout')).ok());
  await q(p,'headerLoginBtn').waitFor({state:'visible'});
  await session(p,401);
  const seconds=Number(emailMeta.resendAfterSeconds);
  const grace=(Number.isInteger(seconds)&&seconds>0&&seconds<=180?Math.max(60,seconds):60)+3;
  const remaining=grace*1000-(Date.now()-sendAt);
  if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  await q(p,'headerLoginBtn').click();
  const loginVerify=p.waitForResponse(r=>r.url()===auth('verify-email-otp')&&r.request().method()==='POST');
  assert.ok((await clickAndWait(p,'proceedToLoginOtpBtn','login-request')).ok());
  assert.equal((await loginVerify).status(),200);
  await q(p,'authModal').waitFor({state:'hidden'});
  await session(p,200);
  assert.equal(count(b,'login-request'),1);
  assert.equal(count(b,'verify-email-otp'),2);
  assert.deepEqual(b.external,[]);
  await b.ctx.close();
  console.log('PASS ordinary return sign-in uses one verification and restores a server session; no outside browser request');
}
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-sync','--disable-component-update','--no-pings']});
  try{await simulateNoCodeAndCooldown(browser);await actualSignupAndReturn(browser);}
  finally{await browser.close();}
})().catch(e=>{console.error(String(e.stack||e).slice(0,2400));process.exitCode=1;});
