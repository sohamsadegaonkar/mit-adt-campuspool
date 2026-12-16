'use strict';
// Verified synthetic HTTPS QA host only. No production, credentials, or OTP logging.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createHash,randomInt,randomBytes}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://campuspool-qa-synthetic.onrender.com';
const qaScript=origin+'/__qa/browser.js';
const expectedScript='09eb1528e6b1c53a9a6a0aac890a78a1620f8552';
const expectedGateway='41d68655968dc66c28aa4c2553b0a29c1a1d23d1';
const blobId=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
function assertCheckout(){
  for(const [file,expected] of [['ops/qa-preview/browser.js',expectedScript],['ops/qa-preview/gateway.cjs',expectedGateway]]){
    assert.equal(blobId(fs.readFileSync(path.join(__dirname,'..',file))),expected,'Git runtime blob '+file);
  }
}
const issued=new Set();
function testPhone(){
  let n;do{n=randomInt(5000,10000);}while(issued.has(n));issued.add(n);
  return '600000'+n;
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
async function openCase(browser,mobile){
  const ctx=await browser.newContext({viewport:mobile?{width:390,height:780}:{width:1280,height:900},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
  if(!mobile)await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin});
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
async function requestAndVerify(p,group){
  const email=group==='Email', scope=email?'email':'phone';
  const verified=recv(p,'verify-'+scope+'-otp');
  const sent=await clickAndWait(p,'resumeSend'+group,'send-'+scope+'-otp');
  assert.equal(sent.status(),200,'fixture request succeeded');
  assert.ok(Object.hasOwn(sent.headers(),'x-campuspool-qa-code'),'fixture response has an automatic code');
  const data=await sent.json();
  assert.equal((await verified).status(),200,'fixture verified once');
  await p.waitForFunction(({group})=>document.getElementById('resume'+group+'Status')?.textContent?.includes('verified'),{group});
  return Number(data.resendAfterSeconds);
}
async function signup(c,mobile){
  const p=c.page, email=q(p,'resumeEmail'), phone=q(p,'resumePhone');
  await q(p,'welcomeRegisterBtn').click();
  await p.waitForFunction(()=>{
    const a=document.getElementById('resumeEmail'),b=document.getElementById('resumePhone');
    return a&&!a.readOnly&&/^campuspoolqa-/.test(a.value)&&b&&!b.readOnly&&/^600000\d{4}$/.test(b.value);
  });
  await p.getByText(/No texts or emails are sent/).waitFor({state:'visible'});
  const group=mobile?'Student':'Faculty / staff', handle='qa-host-'+(mobile?'student-':'staff-')+randomBytes(6).toString('hex');
  const ending=mobile?'students.mituniversity.edu.in':'mituniversity.edu.in';
  const address=handle+'@'+ending, phoneBefore=testPhone(), number=mobile?testPhone():phoneBefore;
  const picker=q(p,'cpQaSignupEmailEnding');
  await email.fill(handle);
  await picker.locator('summary').focus();
  await p.keyboard.press('Enter');
  await picker.getByRole('button',{name:new RegExp(group.replace('/', '\\/'))}).click();
  assert.ok((await email.inputValue())===address,'signup picker preserves account text');
  assert.equal(await picker.getAttribute('open'),null);
  assert.equal(await email.evaluate(el=>document.activeElement===el),true);
  const other=picker.locator('summary');
  await other.click();
  assert.ok(await picker.getByText('@'+ending,{exact:true}).isVisible());
  await p.keyboard.press('Escape');
  assert.equal(await picker.getAttribute('open'),null);
  assert.ok(await q(p,'authModal').isVisible(),'closing suffix picker leaves signup open');
  await phone.fill(phoneBefore);
  assert.equal((await clickAndWait(p,'resumeSaveContacts','registration-start')).status(),201);
  await liveUser(p,false);
  const sentAt=Date.now(), cooldown=await requestAndVerify(p,'Email');
  await liveUser(p,false);
  if(mobile){
    await phone.fill(number);
    assert.equal(await q(p,'resumeSendPhone').isEnabled(),false,'changed contact must be saved before verification');
    const change=await clickAndWait(p,'resumeSaveContacts','registration-contacts');
    assert.ok(change.ok(),'updated number accepted');
    const state=(await change.json()).registration;
    assert.ok(state.email===address&&state.phone===number&&state.emailVerified&&!state.phoneVerified,'changing mobile preserves verified email');
  }
  await requestAndVerify(p,'Phone');
  await q(p,'resumeName').fill(mobile?'Fictional Mobile Rider':'Fictional Desktop Rider');
  const [dept]=await q(p,'resumeDept').selectOption({index:1});
  const done=await clickAndWait(p,'resumeFinalize','register');
  assert.equal(done.status(),201);
  const user=(await done.json()).user, expected={email:address,phone:number,name:mobile?'Fictional Mobile Rider':'Fictional Desktop Rider',dept};
  sameProfile(user,expected);
  await q(p,'authModal').waitFor({state:'hidden'});
  await p.reload({waitUntil:'domcontentloaded'});
  sameProfile(await liveUser(p,true),expected,user.id);
  return {user,expected,sentAt,cooldown};
}
async function signIn(c,mobile,data){
  const p=c.page;
  assert.ok((await clickAndWait(p,'headerLogoutBtn','logout')).ok());
  await q(p,'headerLoginBtn').waitFor({state:'visible'});
  await liveUser(p,false);
  await q(p,'headerLoginBtn').click();
  const id=q(p,'inputLoginIdentifier'), picker=q(p,'cpQaLoginEmailEnding');
  if(mobile)await id.fill(data.expected.email);
  else{
    await id.fill('');
    await p.evaluate(value=>navigator.clipboard.writeText(value),data.expected.email);
    await id.focus();
    await p.keyboard.press('Control+v');
    await p.waitForFunction(value=>document.getElementById('inputLoginIdentifier')?.value===value,data.expected.email);
  }
  assert.ok((await id.inputValue())===data.expected.email,'full email remains intact without an appended ending');
  await id.fill(data.expected.email.split('@')[0]);
  if(mobile){
    await picker.locator('summary').click();
    await picker.getByRole('button',{name:/Student/}).click();
  }else{
    await picker.locator('summary').focus();
    await p.keyboard.press('Enter');
    assert.notEqual(await picker.getAttribute('open'),null);
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    assert.ok(await picker.getByRole('button',{name:/Faculty/}).evaluate(el=>el===document.activeElement),'keyboard reaches Faculty / staff option');
    await p.keyboard.press('Enter');
  }
  assert.ok((await id.inputValue())===data.expected.email,'sign-in picker preserves the account name');
  if(!mobile)await id.fill(data.expected.phone);
  const wait=(Math.max(60,data.cooldown||0)+4)*1000-(Date.now()-data.sentAt);
  if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
  assert.ok((await id.inputValue())===(mobile?data.expected.email:data.expected.phone),'UI did not replace editable identifier during wait');
  const verification=recv(p,'verify-email-otp');
  let checks=0;
  p.on('request',r=>{if(r.url()===auth('verify-email-otp')&&r.method()==='POST')checks++;});
  const started=await clickAndWait(p,'proceedToLoginOtpBtn','login-request');
  assert.equal(started.status(),200,'sign-in lookup accepted the saved test identifier');
  assert.ok(Object.hasOwn(started.headers(),'x-campuspool-qa-code'));
  assert.equal((await verification).status(),200,'automatic sign-in verified the saved test identifier');
  await q(p,'authModal').waitFor({state:'hidden'});
  sameProfile(await liveUser(p,true),data.expected,data.user.id);
  assert.equal(checks,1,'only one automatic sign-in verification');
  assert.deepEqual(c.external,[]);
  assert.deepEqual(c.errors,[]);
}
async function main(){
  assertCheckout();
  const browser=await chromium.launch({headless:true});
  try{
    await Promise.all([true,false].map(async mobile=>{
      const c=await openCase(browser,mobile);
      try{
        const data=await signup(c,mobile);
        await signIn(c,mobile,data);
        console.log('PASS '+(mobile?'390 px: changed mobile after email verification; signed in with edited student address.':'Desktop: clipboard paste, keyboard faculty / staff selection, and sign-in using the edited test phone as identifier.')+' One automatic verification; no off-origin request.');
      }finally{await c.ctx.close();}
    }));
  }finally{await browser.close();}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});