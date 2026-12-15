'use strict';
// Disposable synthetic runtime only. Never log a contact, code, or response body.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const origin='http://127.0.0.1:44180';
assert.equal(process.env.CP_SIGNUP_ORIGIN,origin);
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
  const q=n=>id(p,n),email=mobile?'qa-recovery-mobile@students.mituniversity.edu.in':'qa-recovery-desktop@students.mituniversity.edu.in',phone=mobile?'6000007412':'6000007413',channel=mobile?'sms':'email',target=mobile?phone:email;
  const fakeHeader=r=>Object.hasOwn(r.headers(),'x-campuspool-qa-code');
  const waitText=(id,text)=>p.waitForFunction(({id,text})=>document.getElementById(id)?.textContent?.includes(text),{id,text});
  let recoveryRequests=0;
  p.on('request',r=>{if(r.method()==='POST'&&r.url()===auth('registration-recovery-request'))recoveryRequests++;});
  async function form(returning=false){
    assert.equal((await p.goto(origin+'/',{waitUntil:'domcontentloaded'})).status(),200);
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
    const h=await ctx.request.get(origin+'/healthz',{maxRedirects:0});const info=await h.json();
    assert.ok(h.ok()&&info.qa===true&&info.syntheticOnly===true);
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
    assert.equal(await q('resumeRecovery').locator('select').count(),0,'no recovery type picker');
    await q('resumeRecoveryTarget').fill('not-a-contact');
    await q('resumeRecoverySend').click();
    await waitText('resumeRecoveryNotice','10-digit mobile number');
    assert.equal(recoveryRequests,0,'invalid input does not request a code');
    assert.equal(await q('resumeRecoveryNotice').getAttribute('data-tone'),'error');
    assert.equal(await q('resumeRecoveryNotice').getAttribute('role'),'status');
    assert.ok(await q('resumeRecoveryNotice').evaluate(node=>parseFloat(getComputedStyle(node).borderInlineStartWidth)>=4&&getComputedStyle(node).backgroundColor!=='rgba(0, 0, 0, 0)'),'validation is a highlighted visible callout');
    if(mobile)await q('resumeRecoveryBack').click();else await p.keyboard.press('Escape');
    await q('resumeRecovery').waitFor({state:'hidden'});
    assert.ok(await q('resumeRecoveryOpen').evaluate(el=>el===document.activeElement),'focus returns to recovery link');
    assert.ok(await q('resumeEmail').inputValue()===email&&await q('resumePhone').inputValue()===phone,'back preserves typed signup contacts');
    assert.equal((await click(p,'resumeSaveContacts','registration-start')).status(),201);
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
    await q('resumeRecoveryTarget').fill(mobile?'+91 '+target.slice(0,5)+' '+target.slice(5):target);
    const early=await click(p,'resumeRecoverySend','registration-recovery-request');
    assert.equal(early.status(),200);
    assert.equal(early.request().postDataJSON().channel,channel,'contact determines channel');
    assert.equal(fakeHeader(early),false,'recovery preserves the verification cooldown');
    await waitText('resumeRecoveryNotice','wait a minute');
    assert.equal(await q('resumeRecoveryNotice').getAttribute('data-tone'),'warning');
    assert.equal(await q('resumeRecoveryCode').isVisible(),false);
    const remaining=firstSentAt+(seconds+4)*1000-Date.now();
    if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
    const code=await click(p,'resumeRecoverySend','registration-recovery-request');
    assert.equal(code.status(),200);
    assert.ok(fakeHeader(code),'verified fictional contact gets a recovery code');
    await waitText('resumeRecoveryNotice','Test code filled automatically');
    assert.equal(await q('resumeRecoveryNotice').getAttribute('data-tone'),'success');
    assert.ok(await q('resumeRecoveryCode').evaluate(el=>el.readOnly&&el.type==='password'&&el.value.length===6),'recovery code is filled and masked');
    const recovered=await click(p,'resumeRecoveryVerify','registration-recovery-verify');
    assert.equal(recovered.status(),200);
    const {registration}=await recovered.json();
    assert.ok(registration.email===email&&registration.phone===phone);
    assert.equal(registration.emailVerified,!mobile);
    assert.equal(registration.phoneVerified,mobile);
    await q('resumeRecovery').waitFor({state:'hidden'});
    await waitText('resumeRegistrationNotice','Signup restored.');
    assert.equal(await q('resumeRegistrationNotice').getAttribute('data-tone'),'success');
    await p.waitForFunction(id=>document.activeElement?.id===id,mobile?'resumeSendEmail':'resumeSendPhone');
    assert.equal(await q('resumeFinalize').isEnabled(),false,'recovery does not skip remaining verification');
    const before=await p.request.get(auth('me'),{maxRedirects:0});assert.equal(before.status(),401);
    assert.deepEqual(offsite,[]);
    console.log('PASS '+(mobile?'390px touch emulation: SMS fixture':'Desktop: email fixture and unverified-contact no-code')+'; isolated dialog, restored proof, no app access or outbound message.');
  }finally{await ctx.close();}
}
(async()=>{const browser=await chromium.launch({headless:true});try{await Promise.all([check(browser,false),check(browser,true)]);}finally{await browser.close();}})().catch(err=>{console.error(err.message);process.exitCode=1;});
