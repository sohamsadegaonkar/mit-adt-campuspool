'use strict';
// Exact hosted synthetic preview only. No production, credentials, or OTP logging.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://campuspool-qa-synthetic.onrender.com';
const qaScript=origin+'/__qa/browser.js';
const expectedScript='c679b3cb0ee7d9f893362f7276aca3f8e046e548';
const expectedFixture='537434e1a69b3a2a3c2b342fbcb7291a8f491cb4';
const expectedHtml='969a68c0a34e4ffd7119150f77fcfca59a551325';
const blobId=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
function assertCheckout(){
  for(const [file,expected] of [['ops/qa-preview/browser.js',expectedScript],['index.html',expectedHtml],['e2e/registration-provider-fixture.cjs',expectedFixture]]){
    assert.equal(blobId(fs.readFileSync(path.join(__dirname,'..',file))),expected,'Git runtime blob '+file);
  }
}
const q=(page,id)=>page.locator('#'+id);
const auth=route=>origin+'/api/auth/'+route;
const recv=(page,route)=>page.waitForResponse(r=>r.url()===auth(route)&&r.request().method()==='POST');
async function clickAndWait(page,id,route){
  const pending=recv(page,route);
  await q(page,id).click();
  return pending;
}
async function liveUser(page,authorized) {
  const response=await page.request.get(auth('me'),{maxRedirects:0});
  assert.equal(response.status(),authorized?200:401);
  return authorized?(await response.json()).user:null;
}
function sameProfile(user,expected,previousId){
  assert.ok(user?.isVerified&&/^[0-9a-f-]{36}$/.test(user.id||''),'a verified database user exists');
  assert.ok(user.name===expected.name&&user.dept===expected.dept,'typed profile fields were preserved');
  assert.ok(user.email===expected.email&&String(user.phone||'').slice(-10)===expected.phone,'both assigned contacts belong to the record');
  if(previousId)assert.ok(user.id===previousId,'same persisted user ID');
}
async function openCase(browser){
  const ctx=await browser.newContext({viewport:{width:390,height:780},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const external=[], errors=[];
  await ctx.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(/^https?:$/.test(url.protocol)&&url.origin!==origin){external.push(url.origin);return route.abort();}
    return route.continue();
  });
  const page=await ctx.newPage();
  page.on('pageerror',err=>errors.push(err.name));
  page.setDefaultTimeout(22000);
  const opts={maxRedirects:0,timeout:45000,headers:{'Cache-Control':'no-cache'}};
  const health=await ctx.request.get(origin+'/healthz',opts);
  assert.equal(health.status(),200,'only check the exact HTTPS synthetic host');
  const metadata=await health.json();
  assert.ok(metadata.qa===true&&metadata.syntheticOnly===true,'not a synthetic QA runtime');
  const preflight=await ctx.request.get(qaScript,opts);
  assert.equal(preflight.status(),200,'canonical signup browser script available');
  assert.equal(blobId(await preflight.body()),expectedScript,'canonical HTTPS script must be reviewed bytes before signup');
  const [asset,doc]=await Promise.all([
    page.waitForResponse(r=>r.url()===qaScript&&r.request().resourceType()==='script',{timeout:45000}),
    page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:45000})
  ]);
  assert.equal(doc?.status(),200);
  assert.equal(doc.url(),origin+'/');
  assert.equal(asset.status(),200);
  assert.equal(blobId(await asset.body()),expectedScript,'reviewed browser script loaded by the actual page');
  for(const id of ['welcomePopModal','authModal']){
    assert.equal(await q(page,id).getAttribute('data-dismiss-on-backdrop'),'false','canonical '+id+' must opt out');
  }
  console.log('PASS canonical HTTPS synthetic page uses exact reviewed QA script and both dialog opt-outs');
  await liveUser(page,false);
  return {ctx,page,external,errors};
}
async function tapBackdrop(p,id){
  const target=q(p,id);
  await target.waitFor({state:'visible'});
  const box=await target.boundingBox();
  const x=box.x+4,y=box.y+4;
  assert.equal(await p.evaluate(([a,b])=>document.elementFromPoint(a,b)?.id,[x,y]),id);
  await p.touchscreen.tap(x,y);
  assert.equal(await target.isVisible(),true,id+' remains open after tapping backdrop');
}
async function finishSignup(c,name,index,{probeBackdrop=false}={}){
  const p=c.page;
  if(probeBackdrop)await tapBackdrop(p,'welcomePopModal');
  await q(p,'welcomeRegisterBtn').click();
  await p.waitForFunction(()=>{
    const e=document.getElementById('resumeEmail'), ph=document.getElementById('resumePhone');
    return e?.readOnly&&ph?.readOnly&&/^campuspoolqa-/.test(e.value)&&/^600000\d{4}$/.test(ph.value);
  });
  await p.getByText(/No texts or emails are sent/).waitFor({state:'visible'});
  assert.match(await q(p,'cpPreviewAccountStorage').innerText(),/temporary preview.*fresh private browser session/);
  if(probeBackdrop)await tapBackdrop(p,'authModal');
  const email=await q(p,'resumeEmail').inputValue(),phone=await q(p,'resumePhone').inputValue();
  assert.equal((await clickAndWait(p,'resumeSaveContacts','registration-start')).status(),201);
  await liveUser(p,false);
  assert.equal(await q(p,'resumeFinalize').isEnabled(),false);
  const requestedAt=Date.now(),verifyEmail=recv(p,'verify-email-otp');
  const send=await clickAndWait(p,'resumeSendEmail','send-email-otp');
  assert.ok(send.ok()&&Object.hasOwn(send.headers(),'x-campuspool-qa-code'));
  const cooldown=Number((await send.json()).resendAfterSeconds);
  assert.equal((await verifyEmail).status(),200);
  await p.waitForFunction(()=>/Email verified/.test(document.getElementById('resumeEmailStatus')?.textContent||''));
  await q(p,'resumeName').fill(name);
  const [dept]=await q(p,'resumeDept').selectOption({index});
  if(probeBackdrop){
    await tapBackdrop(p,'authModal');
    assert.equal(await q(p,'resumeName').inputValue(),name);
    assert.equal(await q(p,'resumeDept').inputValue(),dept);
    assert.match(await q(p,'resumeEmailStatus').innerText(),/Email verified/);
  }
  await liveUser(p,false);
  const verifyPhone=recv(p,'verify-phone-otp');
  const sendPhone=await clickAndWait(p,'resumeSendPhone','send-phone-otp');
  assert.ok(sendPhone.ok()&&Object.hasOwn(sendPhone.headers(),'x-campuspool-qa-code'));
  assert.equal((await verifyPhone).status(),200);
  await p.getByText(/Both contacts are verified/).waitFor({state:'visible'});
  await liveUser(p,false);
  const activated=await clickAndWait(p,'resumeFinalize','register');
  assert.equal(activated.status(),201);
  const expected={name,dept,email,phone}, saved=(await activated.json()).user;
  sameProfile(saved,expected);
  await q(p,'authModal').waitFor({state:'hidden'});
  await p.reload({waitUntil:'domcontentloaded'});
  sameProfile(await liveUser(p,true),expected,saved.id);
  return {expected,saved,requestedAt,cooldown};
}
async function checkBurst(c,account){
  const p=c.page;
  assert.ok((await clickAndWait(p,'headerLogoutBtn','logout')).ok());
  await q(p,'headerLoginBtn').waitFor({state:'visible'});
  await liveUser(p,false);
  // Wait only for the pre-existing synthetic email-code send reservation.
  const grace=(Number.isInteger(account.cooldown)&&account.cooldown>0&&account.cooldown<=180?Math.max(60,account.cooldown):60)+3;
  const remaining=account.requestedAt+grace*1000-Date.now();
  if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  const identifier=account.expected.email;
  assert.match(identifier,/^campuspoolqa-[a-f0-9]{18}@students\.mituniversity\.edu\.in$/);
  // Use the same-origin fixture with the browser's existing case cookie.
  // Never read or print the value of any test code.
  async function request(){
    const r=await c.ctx.request.post(auth('login-request'),{
      maxRedirects:0,timeout:5000,
      headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json'},
      data:{identifier}
    });
    const body=await r.json();return {status:r.status(),code:Object.hasOwn(r.headers(),'x-campuspool-qa-code'),wait:body.retryAfter};
  }
  const at=Date.now(),receipts=[];
  for(let i=0;i<4;i++)receipts.push(await request());
  const elapsed=Date.now()-at;
  assert.ok(elapsed<5000,'four requests reached the disposable server in one five-second window');
  assert.deepEqual(receipts.map(x=>x.status),[200,200,200,429],'the short lookup limit starts on the fourth request');
  assert.deepEqual(receipts.map(x=>x.code),[true,false,false,false],'only one fictional code is issued');
  assert.ok(Number.isInteger(receipts[3].wait)&&receipts[3].wait>=1&&receipts[3].wait<=5,'fourth attempt gets the short-window retry time');
  console.log('PASS lookup requests one through three are accepted; four is limited inside five seconds; one fake code only');
  const waitMs=Math.max(0,at+5200-Date.now());
  if(waitMs)await new Promise(resolve=>setTimeout(resolve,waitMs));
  // The browser now makes an accepted repeat after the short window without
  // asking the owner for anything. Its previous synthetic code was not sent.
  await q(p,'headerLoginBtn').click();
  await p.waitForFunction(expected=>document.getElementById('inputLoginIdentifier')?.value===expected,identifier);
  const codeRequests=[];
  p.on('request',r=>{if(r.method()==='POST'&&r.url()===auth('verify-email-otp'))codeRequests.push(r.method());});
  const after=await clickAndWait(p,'proceedToLoginOtpBtn','login-request');
  assert.equal(after.status(),200,'one lookup is allowed after the short window expires');
  assert.equal(Object.hasOwn(after.headers(),'x-campuspool-qa-code'),false,'expiry of the lookup window does not end the code-send cooldown');
  const guidance=p.locator('#emailOtpInboxBanner p');
  await guidance.waitFor({state:'visible'});
  assert.match(await guidance.innerText(),/No code is ready\..*wait and try again/i);
  assert.equal(codeRequests.length,0,'no automatic verification without a code');
  console.log('PASS accepted repeat explains that no code is ready and what to do next');
  const long=await request();
  assert.equal(long.status,429,'the longer per-identifier limit still applies');
  assert.ok(long.wait>5,'longer protection remains distinct from the short-window limit');
  console.log('PASS short-window expiry allows a lookup, not a resend; longer account protection remains');
  await liveUser(p,false);
}
async function main(){
  assertCheckout();
  const browser=await chromium.launch({headless:true});
  try{
    const first=await openCase(browser);
    const a=await finishSignup(first,'Fictional QA Registration One',1,{probeBackdrop:true});
    console.log('PASS an emulated touch at 390px on either backdrop preserves the signup, entered profile and verification');
    await checkBurst(first,a);
    assert.deepEqual(first.external,[]);
    assert.deepEqual(first.errors,[]);
    console.log('PASS no off-origin browser requests; all contacts and records are disposable synthetic data');
  }finally{await browser.close();}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});
