'use strict';
// Disposable synthetic runtime only. Never log a contact, code, or response body.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createHash,randomBytes,randomInt}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const origin='https://campuspool-qa-synthetic.onrender.com';
const pins={
  "ops/qa-preview/browser.js": "67595b6c74ab9339a44b052b430041313bc9e8ef",
  "registration-ui.js": "f01e76b6114f816004c33036ff6dd79a82a155c4",
  "index.html": "81b852b778f4cf94a42ad0546786bb1c2bf2584c",
  "ops/qa-preview/gateway.cjs": "41d68655968dc66c28aa4c2553b0a29c1a1d23d1"
};
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
for(const [file,expected] of Object.entries(pins)){
  assert.equal(blob(fs.readFileSync(path.join(__dirname,'..',file))),expected,'reviewed blob '+file);
}
const generated=new Set();
function testNumber(){
  let n;do{n=randomInt(5000,10000)}while(generated.has(n));
  generated.add(n);
  return '600000'+n;
}
async function preflight(ctx){
  const opts={maxRedirects:0,timeout:45000,headers:{'Cache-Control':'no-cache'}};
  const response=await ctx.request.get(origin+'/healthz',opts);
  assert.equal(response.status(),200,'verified synthetic HTTPS health');
  const info=await response.json();
  assert.ok(info.qa===true&&info.syntheticOnly===true,'host must be synthetic-only');
  // Verify exact asset bytes on the page's own requests below.
}
const id=(p,n)=>p.locator('#'+n);
const auth=(name)=>origin+'/api/auth/'+name;
const recv=(p,name)=>p.waitForResponse(r=>r.request().method()==='POST'&&r.url()===auth(name));
async function click(p,button,route){
  const response=recv(p,route);
  await id(p,button).click();
  return await response;
}
async function check(browser,mobile){
  const ctx=await browser.newContext({viewport:mobile?{width:390,height:780}:{width:1280,height:900},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
  const offsite=[];
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(/^https?:$/.test(u.protocol)&&u.origin!==origin){offsite.push(u.origin);return r.abort();}
    return r.continue();
  });
  await ctx.addInitScript(()=>window.addEventListener('campuspool:session-changed',()=>requestAnimationFrame(()=>{window.__qaSessionPainted=true;}),{once:true}));
  const p=await ctx.newPage();
  p.setDefaultTimeout(22000);
  const q=n=>id(p,n),email='qa-hostrec-'+randomBytes(8).toString('hex')+'@students.mituniversity.edu.in',phone=testNumber(),channel=mobile?'sms':'email',target=mobile?phone:email;
  const fakeHeader=r=>Object.hasOwn(r.headers(),'x-campuspool-qa-code');
  const waitText=(id,text)=>p.waitForFunction(({id,text})=>document.getElementById(id)?.textContent?.includes(text),{id,text});
  let recoveryRequests=0;
  p.on('request',r=>{if(r.method()==='POST'&&r.url()===auth('registration-recovery-request'))recoveryRequests++;});
  async function form(returning=false){
    const [doc,adapter,controller]=await Promise.all([
      p.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:45000}),
      p.waitForResponse(r=>r.url()===origin+'/__qa/browser.js'&&r.request().resourceType()==='script'),
      p.waitForResponse(r=>r.url()===origin+'/registration-ui.js'&&r.request().resourceType()==='script')
    ]);
    assert.equal(doc?.status(),200);
    assert.equal(doc.url(),origin+'/');
    assert.equal(blob(await adapter.body()),pins['ops/qa-preview/browser.js'],'browser actually loaded reviewed QA adapter');
    assert.equal(blob(await controller.body()),pins['registration-ui.js'],'browser actually loaded reviewed registration controller');
    await p.waitForFunction(()=>window.__qaSessionPainted===true);
    if(returning){
      await q('headerLoginBtn').click();
      await q('switchToRegisterLink').click();
    }else await q('welcomeRegisterBtn').click();
    await q('resumeRecoveryOpen').waitFor({state:'visible'});
    await p.waitForFunction(()=>/^campuspoolqa-/.test(document.getElementById('resumeEmail')?.value||''));
    assert.equal(await q('resumeRecovery').isVisible(),false,'recovery fields do not appear in signup');
    assert.equal(await q('resumeRecoveryCode').isVisible(),false);
  }
  try{
    await preflight(ctx);
    await form();
    await q('resumeEmail').fill(email);
    await q('resumePhone').fill(phone);
    await q('resumeRecoveryOpen').click();
    await q('resumeRecovery').waitFor({state:'visible'});
    assert.ok(await q('resumeRecovery').evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return el.open&&el.matches(':modal')&&rect.left>=12&&rect.right<=innerWidth-12&&rect.bottom<=innerHeight&&getComputedStyle(el).backgroundColor==='rgb(255, 255, 255)';
    }),'separate styled dialog fits the viewport');
    assert.equal(await q('resumeRecoveryCode').isVisible(),false);
    assert.equal(recoveryRequests,0,'opening recovery never sends a code');
    if(mobile)await q('resumeRecoveryBack').click();else await p.keyboard.press('Escape');
    await q('resumeRecovery').waitFor({state:'hidden'});
    assert.ok(await q('resumeRecoveryOpen').evaluate(el=>el===document.activeElement),'focus returns to recovery link');
    assert.ok(await q('resumeEmail').inputValue()===email&&await q('resumePhone').inputValue()===phone,'back preserves typed signup contacts');
    let saved=await click(p,'resumeSaveContacts','registration-start');
    if(saved.status()===429){
      const retry=Number(saved.headers()['retry-after']);
      assert.ok(Number.isInteger(retry)&&retry>0&&retry<=140,'registration hit ordinary rate limit; Retry-After seconds: '+retry);
      console.log('Respecting synthetic signup cooldown: '+retry+' seconds');
      await new Promise(resolve=>setTimeout(resolve,(retry+2)*1000));
      saved=await click(p,'resumeSaveContacts','registration-start');
    }
    assert.equal(saved.status(),201,'registration-start on '+(mobile?'390px emulated':'desktop'));
    const kind=mobile?'phone':'email';
    const firstVerification=recv(p,'verify-'+kind+'-otp');
    const firstSentAt=Date.now();
    const firstSend=await click(p,mobile?'resumeSendPhone':'resumeSendEmail','send-'+kind+'-otp');
    assert.ok(fakeHeader(firstSend));
    const seconds=Number((await firstSend.json()).resendAfterSeconds);
    assert.ok(Number.isInteger(seconds)&&seconds>0&&seconds<=180,'bounded verification cooldown');
    assert.equal((await firstVerification).status(),200);
    await waitText(mobile?'resumePhoneStatus':'resumeEmailStatus','verified');
    if(!mobile){
      // Forget only the app's synthetic session; keep this browser's isolated QA ownership.
      // This is a test fixture, not a public cross-session recovery or security bypass.
      const forgot=await p.evaluate(async()=>{const r=await fetch('/__qa/forget-app-session',{method:'POST'});return r.ok;});
      assert.equal(forgot,true);
      await form(true);
      await q('resumeRecoveryOpen').click();
      await q('resumeRecoveryTarget').fill(phone);
      await q('resumeRecoveryChannel').selectOption('sms');
      await q('resumeRecoveryTarget').fill(phone);
      const none=await click(p,'resumeRecoverySend','registration-recovery-request');
      assert.equal(none.status(),200);
      assert.equal(fakeHeader(none),false,'unverified contact gets no synthetic code');
      await waitText('resumeRecoveryNotice','No test code is available');
      assert.equal(await q('resumeRecoveryCode').isVisible(),false,'no empty box for a missing synthetic code');
      assert.equal(await q('resumeRecoveryVerify').isEnabled(),false);
      await q('resumeRecoveryBack').click();
    }else{
      const forgot=await p.evaluate(async()=>{const r=await fetch('/__qa/forget-app-session',{method:'POST'});return r.ok;});
      assert.equal(forgot,true);
      await form(true);
    }
    await q('resumeRecoveryOpen').click();
    await q('resumeRecoveryChannel').selectOption(channel);
    await q('resumeRecoveryTarget').fill(target);
    const early=await click(p,'resumeRecoverySend','registration-recovery-request');
    assert.equal(early.status(),200);
    assert.equal(fakeHeader(early),false,'recovery preserves the verification cooldown');
    await waitText('resumeRecoveryNotice','wait a minute');
    assert.equal(await q('resumeRecoveryCode').isVisible(),false);
    const remaining=firstSentAt+(seconds+4)*1000-Date.now();
    if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
    const code=await click(p,'resumeRecoverySend','registration-recovery-request');
    assert.equal(code.status(),200);
    assert.ok(fakeHeader(code),'verified fictional contact gets a recovery code');
    await waitText('resumeRecoveryNotice','Test code filled automatically');
    assert.ok(await q('resumeRecoveryCode').evaluate(el=>el.readOnly&&el.type==='password'&&el.value.length===6),'recovery code is filled and masked');
    const recovered=await click(p,'resumeRecoveryVerify','registration-recovery-verify');
    assert.equal(recovered.status(),200);
    const {registration}=await recovered.json();
    assert.ok(registration.email===email&&registration.phone===phone);
    assert.equal(registration.emailVerified,!mobile);
    assert.equal(registration.phoneVerified,mobile);
    await q('resumeRecovery').waitFor({state:'hidden'});
    await waitText('resumeRegistrationNotice','Signup restored.');
    await p.waitForFunction(id=>document.activeElement?.id===id,mobile?'resumeSendEmail':'resumeSendPhone');
    assert.equal(await q('resumeFinalize').isEnabled(),false,'recovery does not skip remaining verification');
    const before=await p.request.get(auth('me'),{maxRedirects:0});assert.equal(before.status(),401);
    assert.deepEqual(offsite,[]);
    console.log('PASS '+(mobile?'390px touch emulation: SMS fixture':'Desktop: email fixture and unverified-contact no-code')+'; isolated dialog, restored proof, no app access or outbound message.');
  }finally{await ctx.close();}
}
(async()=>{const browser=await chromium.launch({headless:true});try{await check(browser,false);await check(browser,true);}finally{await browser.close();}})().catch(err=>{console.error(err.message);process.exitCode=1;});
