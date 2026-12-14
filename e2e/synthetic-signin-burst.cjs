'use strict';
// Single-use QA image only. No live targets, credentials, or OTP logging.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const origin='http://127.0.0.1:44180';
assert.equal(process.env.CP_SIGNUP_ORIGIN,origin);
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
  const health=await ctx.request.get(origin+'/healthz');
  const metadata=await health.json();
  assert.ok(health.ok()&&metadata.qa===true&&metadata.syntheticOnly===true);
  assert.equal((await page.goto(origin+'/',{waitUntil:'domcontentloaded'})).status(),200);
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
  const after=await request();
  assert.equal(after.status,200,'one lookup is allowed after the short window expires');
  assert.equal(after.code,false,'expiry of the lookup window does not end the code-send cooldown');
  const long=await request();
  assert.equal(long.status,429,'the longer per-identifier limit still applies');
  assert.ok(long.wait>5,'longer protection remains distinct from the short-window limit');
  console.log('PASS short-window expiry allows a lookup, not a resend; longer account protection remains');
  await liveUser(p,false);
}
async function main(){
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
