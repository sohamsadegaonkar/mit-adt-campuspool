'use strict';
// Local test of the exact QA browser adapter. No real or localhost network.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {authCooldown}=require('./gateway.cjs');
const script=readFileSync(require.resolve('./browser.js'),'utf8');
const sample='481793'; // invented; not an actual code
const origin='http://127.0.0.1:44180';
const issued={'email':'send-email-otp',sms:'send-phone-otp',login:'login-request',recovery:'registration-recovery-request'};
function dom(){
  let map=new Map(),observers=[],frames=[],timers=[],absent=new Set(),start,results=[],trees=[],stamp=Date.parse('2026-12-14T09:35:00Z');
  class El {
    constructor(id=''){this.id=id;this.attrs={};this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.clicks=0;this.handlers={};this.children=[]}
    closest(sel){if(sel==='button')return this;return this.parent?.hidden?this.parent:null}
    querySelector(){return null}
    setAttribute(name,value){this.attrs[name]=value}
    append(...els){this.children.push(...els);trees.push(...els)}
    after(...els){this.append(...els)}
    prepend(...els){this.append(...els)}
    addEventListener(type,callback){(this.handlers[type]??=[]).push(callback)}
    dispatchEvent(){}
    click(){this.clicks++;for(const cb of this.handlers.click??[])cb({target:this,preventDefault(){},stopImmediatePropagation(){}})}
  }
  const element=id=>{if(!map.has(id))map.set(id,new El(id));return map.get(id)};
  const auth=element('authModal');
  const registration=element('resumeRegistrationView');
  const step2=element('authStep2EmailOtp');
  const fields= ['resumeEmailCode','resumePhoneCode','resumeRecoveryCode','inputEmailOtp'];
  for(const id of fields)element(id).parent=id==='inputEmailOtp'?step2:registration;
  for(const id of ['resumeVerifyEmail','resumeVerifyPhone','verifyEmailOtpBtn'])element(id).parent=id==='verifyEmailOtpBtn'?step2:registration;
  const calls=[];
  const window={
    fetch:async(u)=>{
      calls.push(u);
      if(u==='/__qa/identity')return Response.json({email:'campuspoolqa-0123456789abcdef01@students.mituniversity.edu.in',phone:'6000000123'});
      const result=results.shift();
      assert.ok(result,'unexpected request');
      return await result;
    },
    addEventListener(name,cb){if(name==='DOMContentLoaded')start=cb},
    open(){}, close(){},
  };
  const document={getElementById:id=>absent.has(id)?null:element(id),createElement:()=>new El(),head:new El(),body:new El()};
  const context={document,window,URL,location:new URL(origin),Element:El,Event:class{},setTimeout:(cb,ms)=>timers.push([stamp+ms,cb]),
    requestAnimationFrame:cb=>frames.push(cb),MutationObserver:class{
      constructor(cb){this.cb=cb}
      observe(node){if(node===auth)observers.push(this.cb)}
    },Date:{now:()=>stamp}};
  step2.hidden=true;
  vm.runInNewContext(script,context);start();
  return {
    element,document,auth,registration,step2,fields,trees,calls,
    tick(ms){stamp+=ms;for(const [at,cb] of timers.filter(t=>t[0]<=stamp))cb();timers=timers.filter(t=>t[0]>stamp)},
    remove(id){absent.add(id)},
    restore(id){absent.delete(id)},
    switchView(link,to){
      element(link).click();
      registration.hidden=to!=='register';step2.hidden=true;
      if(to!=='register'){
        element('resumeEmail').value='';
        element('resumePhone').value='';
      }
      this.signal();
    },
    signal(){for(const cb of observers)cb(); for(const cb of frames.splice(0))cb()},
    async loginReady(){await new Promise(r=>setImmediate(r));},
    respond(path,response){results.push(response);return window.fetch(path)},
    request(group,{status=200,code=sample,headerGroup=group,url=origin}={}){
      const headers=status===429?{'Retry-After':'29'}:{'X-CampusPool-QA-Code':code,'X-CampusPool-QA-Field':headerGroup};
      return this.respond(url+'/api/auth/'+issued[group],new Response('{}',{status,headers}));
    },
    clickCapture(id){
      let stopped=false;
      for(const cb of element('authForm').handlers.click??[])cb({target:element(id),preventDefault(){stopped=true},stopImmediatePropagation(){}});
      return stopped;
    }
  };
}
test('normal form preloads assigned fictional details with a small no-send notice, no separate test UI',async()=>{
  const h=dom(); await h.loginReady();
  assert.equal(h.element('resumePhone').value,'6000000123');
  h.switchView('switchToSignInLink','login');
  assert.equal(h.element('inputLoginIdentifier').value,'campuspoolqa-0123456789abcdef01@students.mituniversity.edu.in');
  assert.equal(h.element('inputLoginIdentifier').readOnly,true);
  assert.equal(h.element('proceedToLoginOtpBtn').textContent,'Continue');
  assert.ok(h.trees.some(n=>n.textContent.includes('No texts or emails are sent')));
  assert.doesNotMatch(h.trees.map(n=>n.textContent).join(' '),/Start test signup|Test a lost session|Refill the fake code/);
  assert.deepEqual(h.calls,['/__qa/identity']);
});
for(const [group,field,verify] of [['email','resumeEmailCode','resumeVerifyEmail'],['sms','resumePhoneCode','resumeVerifyPhone'],['login','inputEmailOtp','verifyEmailOtpBtn']]){
  test(group+' fills and invokes ordinary Verify once, after it is available',async()=>{
    const h=dom();await h.loginReady();
    const button=h.element(verify);
    const input=h.element(field);
    button.disabled=true;
    if(group==='login')h.registration.hidden=true;
    await h.request(group);h.signal();
    assert.equal(button.clicks,0);
    assert.equal(input.value,'');
    if(group==='login')h.step2.hidden=false;
    button.disabled=false;
    button.addEventListener('click',()=>assert.equal(input.value,sample));
    h.signal();h.signal();
    assert.equal(button.clicks,1);
  });
}
test('no automatic Verify from an aborted view, mismatched or missing fixture header, foreign origin, or cooldown',async()=>{
  const h=dom();await h.loginReady();
  let finish;
  const waiting=h.respond(origin+'/api/auth/send-email-otp',new Promise(r=>finish=r));
  h.element('tabAuthSignIn').click();
  finish(new Response('{}',{headers:{'X-CampusPool-QA-Code':sample,'X-CampusPool-QA-Field':'email'}}));
  await waiting;
  await h.request('email',{headerGroup:'sms'});
  await h.request('email',{code:''});
  await h.request('email',{url:'https://fixture.invalid'});
  const cooled=await h.request('email',{status:429});
  h.signal();
  assert.equal(cooled.status,429);
  assert.equal(h.element('resumeEmailCode').value,'');
  assert.equal(h.element('resumeVerifyEmail').clicks,0);
  assert.equal(h.element('resumeVerifyPhone').clicks,0);
  assert.equal(h.clickCapture('resumeSendEmail'),true);
  assert.match(h.trees.find(n=>n.id==='cpPreviewStatus').textContent,/29 seconds/);
  const count=h.calls.length;
  h.tick(30000);h.signal();
  assert.equal(h.clickCapture('resumeSendEmail'),false);
  assert.equal(h.calls.length,count); // nothing auto-resends
});
test('synthetic recovery fills only its own input and does not advance itself',async()=>{
  const h=dom();await h.loginReady();
  await h.request('recovery');h.signal();h.signal();
  assert.equal(h.element('resumeRecoveryCode').value,sample);
  assert.equal(h.element('resumeRecoveryVerify').clicks,0);
});
test('ordinary sign-in/create-account links and modal reopen repopulate before a click',async()=>{
  const h=dom();await h.loginReady();
  h.switchView('switchToSignInLink','login');
  assert.equal(h.element('resumeEmail').value,'');
  h.element('resumeRegistrationDetails').hidden=true;
  h.switchView('switchToRegisterLink','register');
  assert.equal(h.element('resumeEmail').value,'');
  h.element('resumeRegistrationDetails').hidden=false;
  h.signal();
  assert.match(h.element('resumeEmail').value,/^campuspoolqa-/);
  assert.equal(h.element('resumePhone').value,'6000000123');
  assert.equal(h.element('resumeEmail').readOnly,true);
  h.element('closeAuthModalBtn').click();
  h.auth.hidden=true;
  h.element('resumeEmail').value='';
  h.element('resumePhone').value='';
  h.signal();
  h.auth.hidden=false;h.signal();
  assert.match(h.element('resumeEmail').value,/^campuspoolqa-/);
  assert.equal(h.element('resumePhone').value,'6000000123');
  assert.deepEqual(h.calls,['/__qa/identity']);
});
test('a late response from a departed ordinary view cannot verify after returning',async()=>{
  const h=dom();await h.loginReady();
  let finish;
  const waiting=h.respond(origin+'/api/auth/send-email-otp',new Promise(resolve=>finish=resolve));
  h.switchView('switchToSignInLink','login');
  h.switchView('switchToRegisterLink','register');
  finish(new Response('{}',{headers:{'X-CampusPool-QA-Code':sample,'X-CampusPool-QA-Field':'email'}}));
  await waiting;h.signal();
  assert.equal(h.element('resumeVerifyEmail').clicks,0);
  await h.request('email');h.signal();h.signal();
  assert.equal(h.element('resumeVerifyEmail').clicks,1);
});
test('no verification when its control is absent; an ineligible late control cannot use the code',async()=>{
  const h=dom();await h.loginReady();
  h.remove('resumeVerifyEmail');
  await h.request('email');h.signal();
  assert.match(h.trees.find(n=>n.id==='cpPreviewStatus').textContent,/Return to the previous step/);
  assert.equal(h.element('resumeEmailCode').value,'');
  h.restore('resumeVerifyEmail');h.signal();
  assert.equal(h.element('resumeVerifyEmail').clicks,0);
  const b=h.element('resumeVerifyPhone');b.disabled=true;
  await h.request('sms');h.signal();
  h.tick(1600);b.disabled=false;h.signal();
  assert.equal(b.clicks,0);
  assert.equal(h.calls.length,3); // only details plus the two explicit requests
});
test('resending from the current login code view still verifies a newly issued code once',async()=>{
  const h=dom();await h.loginReady();
  h.switchView('switchToSignInLink','login');
  h.step2.hidden=false;
  await h.request('login');h.signal();h.signal();
  assert.equal(h.element('verifyEmailOtpBtn').clicks,1);
  await h.request('login',{code:''});h.signal();
  assert.equal(h.element('inputEmailOtp').value,'');
  assert.equal(h.element('verifyEmailOtpBtn').clicks,1);
});
test('QA cooldown does not return internal implementation detail; preserves lockout code and delay',()=>{
  assert.deepEqual(authCooldown(Buffer.from(JSON.stringify({error:'AUTH_STRICT',message:'internal label',hint:'private'})),'29'),
    {error:'RATE_LIMITED',message:'Please wait 29 seconds and try again.',retryAfter:29});
  assert.deepEqual(authCooldown(Buffer.from('{"error":"OTP_LOCKED","retryAfter":600}'),undefined),
    {error:'OTP_LOCKED',message:'Please wait 600 seconds and try again.',retryAfter:600});
  assert.deepEqual(authCooldown(Buffer.from('bad format'),'-1'),{error:'RATE_LIMITED',message:'Please wait a moment and try again.'});
});
