'use strict';
// Exact hosted synthetic preview only. No production, credentials, or OTP logging.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://campuspool-qa-synthetic.onrender.com';
const qaScript=origin+'/__qa/browser.js';
const expectedScript='4f86d62cd8738b806325a8ed6c72448c63afcb2b';
const expectedHtml='969a68c0a34e4ffd7119150f77fcfca59a551325';
const blobId=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
function assertCheckout(){
  for(const [file,expected] of [['ops/qa-preview/browser.js',expectedScript],['index.html',expectedHtml]]){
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
  await p.getByText('Test account saved in this preview.',{exact:true}).waitFor({state:'visible'});
  await p.reload({waitUntil:'domcontentloaded'});
  sameProfile(await liveUser(p,true),expected,saved.id);
  return {expected,saved,requestedAt,cooldown};
}
async function reenterCase(c,account){
  const p=c.page;
  assert.ok((await clickAndWait(p,'headerLogoutBtn','logout')).ok());
  await q(p,'headerLoginBtn').waitFor({state:'visible'});
  await liveUser(p,false);

  await q(p,'headerLoginBtn').click();
  await q(p,'closeAuthModalBtn').click();
  await q(p,'authModal').waitFor({state:'hidden'});
  await q(p,'headerLoginBtn').click();
  await p.keyboard.press('Escape');
  await q(p,'authModal').waitFor({state:'hidden'});
  console.log('PASS explicit Close and Escape still work');

  // Respect the ordinary cooldown before asking for a test sign-in code.
  const reported=account.cooldown;
  const grace=(Number.isInteger(reported)&&reported>0&&reported<=180?Math.max(60,reported):60)+3;
  const remaining=account.requestedAt+grace*1000-Date.now();
  if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  await q(p,'headerLoginBtn').click();
  await p.waitForFunction(()=>/^campuspoolqa-/.test(document.getElementById('inputLoginIdentifier')?.value||''));
  const verified=recv(p,'verify-email-otp');
  assert.ok((await clickAndWait(p,'proceedToLoginOtpBtn','login-request')).ok());
  assert.equal((await verified).status(),200);
  await q(p,'authModal').waitFor({state:'hidden'});
  sameProfile(await liveUser(p,true),account.expected,account.saved.id);
  console.log('PASS after logout, a fresh ordinary sign-in reads the same account ID, contacts, name and department from PostgreSQL');
}
async function main(){
  assertCheckout();
  const browser=await chromium.launch({headless:true});
  try{
    const first=await openCase(browser);
    const a=await finishSignup(first,'Fictional QA Registration One',1,{probeBackdrop:true});
    console.log('PASS an emulated touch at 390px on either backdrop preserves the signup, entered profile and verification');
    console.log('PASS one fictional activation gives explicit saved feedback and the same account survives reload');
    await reenterCase(first,a);
    assert.equal(first.external.length,0,'no off-origin requests');
    assert.equal(first.errors.length,0,'no browser exceptions');
    console.log('PASS no off-origin browser requests; all contacts and records are disposable synthetic data');
  }finally{await browser.close();}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});
