'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'registration-ui.js'),'utf8');

const contacts={email:'fixture@example.invalid',phone:'9000000000'};
function harness(initial=null,{confirmed=true,enabled=true}={}){
  let state=initial,focus=null,opened=0;
  const calls=[],nodes=new Map();
  function el(id){
    if(!nodes.has(id)){
      const attrs=new Map(),handlers=new Map(),classes=new Set();
      nodes.set(id,{
        value:'',textContent:'',disabled:false,options:[],validity:{typeMismatch:false},
        setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k),removeAttribute:k=>attrs.delete(k),
        addEventListener:(k,fn)=>handlers.set(k,fn),
        classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),toggle:(k,on)=>on?classes.add(k):classes.delete(k)},
        querySelectorAll:()=>[],focus:()=>{focus=id;},append:()=>{},
        click:()=>el(id).disabled?undefined:handlers.get('click')?.(),
        input:()=>handlers.get('input')?.()
      });
    }
    return nodes.get(id);
  }
  const result=data=>({ok:true,json:async()=>data});
  async function fetch(url,opts){
    const route=url.split('/').pop();
    calls.push({route,body:opts.body?JSON.parse(opts.body):null});
    if(route==='registration-config')return result({enabled});
    if(route==='registration-start')state={...contacts,emailVerified:false,phoneVerified:false};
    if(route==='verify-email-otp')state={...state,emailVerified:true};
    if(route==='verify-phone-otp')state={...state,phoneVerified:true};
    if(route==='register')state=null;
    return result({registration:state});
  }
  const window={refreshSession:async()=>confirmed,closeAuthModal:()=>{opened++;}};
  vm.runInNewContext(source,{window,document:{getElementById:el},fetch,AbortSignal});
  return {el,calls,focus:()=>focus,opened:()=>opened,async open(){
    window.CampusRegistrationUI.setMode('register');
    await new Promise(resolve=>setImmediate(resolve));
  }};
}
const notice=h=>h.el('resumeRegistrationNotice').textContent;
test('both contacts must be entered before saving a draft',async()=>{
  const h=harness();
  await h.open();
  h.el('resumeEmail').value=contacts.email;
  await h.el('resumeSaveContacts').click();
  assert.equal(h.focus(),'resumePhone');
  assert.equal(h.el('resumePhone').getAttribute('aria-invalid'),'true');
  assert.equal(h.el('resumeSendEmail').disabled,true);
  assert.equal(h.calls.some(c=>c.route==='registration-start'),false);
  h.el('resumePhone').value=contacts.phone;
  h.el('resumePhone').input();
  assert.equal(h.el('resumePhone').getAttribute('aria-invalid'),undefined);
  await h.el('resumeSaveContacts').click();
  assert.deepEqual(h.calls.at(-1),{route:'registration-start',body:contacts});
  assert.match(notice(h),/Choose email or mobile/);
  assert.equal(h.el('resumeVerifyEmail').disabled,false);
  assert.equal(h.el('resumeVerifyPhone').disabled,false);
});
for(const [first,second,remaining] of [['Email','Phone','mobile number'],['Phone','Email','university email']]){
  test(first+' first: one verified stays locked; both allow completion',async()=>{
    const h=harness({...contacts,emailVerified:false,phoneVerified:false});
    await h.open();
    await h.el('resumeVerify'+first).click();
    assert.match(notice(h),new RegExp('Verify your '+remaining));
    assert.equal(h.el('resumeVerify'+first).disabled,true);
    assert.equal(h.el('resumeVerify'+second).disabled,false);
    assert.equal(h.el('resumeFinalize').disabled,true);
    await h.el('resumeFinalize').click();
    assert.equal(h.calls.some(c=>c.route==='register'),false);
    await h.el('resumeVerify'+second).click();
    assert.equal(h.el('resumeFinalize').disabled,false);
    await h.el('resumeFinalize').click();
    assert.equal(h.opened(),1);
  });
}
test('trusted partial resume focuses the pending channel without a name',async()=>{
  for(const [emailVerified,next] of [[true,'resumeSendPhone'],[false,'resumeSendEmail']]){
    const h=harness({...contacts,emailVerified,phoneVerified:!emailVerified});
    await h.open();
    assert.equal(h.focus(),next);
    assert.equal(h.el('resumeName').value,'');
    assert.equal(h.el('resumeFinalize').disabled,true);
    assert.equal(h.calls.length,2);
  }
});
test('both proofs do not unlock when the normal session is unconfirmed',async()=>{
  const h=harness({...contacts,emailVerified:true,phoneVerified:true},{confirmed:false});
  await h.open();
  await h.el('resumeFinalize').click();
  assert.equal(h.opened(),0);
});
test('feature-off leaves ordinary registration visible',async()=>{
  const h=harness(null,{enabled:false});
  await h.open();
  assert.equal(h.el('resumeRegistrationView').classList.contains('hidden'),true);
  assert.equal(h.el('authRegisterView').classList.contains('hidden'),false);
  assert.equal(h.calls.length,1);
});