'use strict';
(() => {
  const raw=window.fetch.bind(window);
  const sameOriginUrl=value=>{try{return new URL(typeof value==='string'?value:value?.url,location.href);}catch{return null;}};
  const byId=id=>document.getElementById(id);
  const shown=node=>node&&!node.hidden&&!node.closest('[hidden], .hidden');
  const capture={
    email:{ids:['resumeEmailCode','inputEmailOtp'],next:'Verify email'},
    sms:{ids:['resumePhoneCode','inputPhoneOtp'],next:'Verify mobile'},
    recovery:{ids:['resumeRecoveryCode'],next:'Recover saved registration'},
    login:{ids:['inputEmailOtp'],next:'Verify fake code and sign in'},
  };
  const contactIds=['resumeEmail','resumePhone','inputStudentEmail','inputStudentPhone','inputLoginIdentifier','resumeRecoveryTarget'];
  const codes=new Map();
  let person=null, loading=null, pendingLoginFill=null, pendingActivationFocus=false, guide, status, welcome, nextPanel, retry, refill, signedIn, registerTab;
  const normalOpen=window.open.bind(window);
  window.open=(url,...args)=>sameOriginUrl(url)?.origin===location.origin?normalOpen(url,...args):null;
  Object.defineProperty(window,'__campusPoolQADevicePosition',{value:null,writable:false,configurable:false});
  window.addEventListener('click',e=>{
    const link=e.target instanceof Element?e.target.closest('a[href]'):null;
    if(link&&sameOriginUrl(link.href)?.origin!==location.origin){e.preventDefault();e.stopImmediatePropagation();}
  },true);

  function say(node,text){
    if(node&&node.textContent!==text)node.textContent=text;
  }
  function setHidden(el,hidden){if(el&&el.hidden!==hidden)el.hidden=hidden;}
  function fill(id,value){
    const el=byId(id);
    if(!el||el.value===value)return;
    el.value=value;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function applyPerson(){
    if(!person)return;
    for(const id of ['resumeEmail','inputStudentEmail','inputLoginIdentifier'])fill(id,person.email);
    for(const id of ['resumePhone','inputStudentPhone'])fill(id,person.phone);
    fill('resumeRecoveryTarget',byId('resumeRecoveryChannel')?.value==='sms'?person.phone:person.email);
    for(const id of ['resumeName','inputStudentName'])if(!byId(id)?.value.trim())fill(id,'CampusPool Test Student');
  }
  function getPerson(){
    if(person){applyPerson();return Promise.resolve(person);}
    if(!loading){
      retry.hidden=true;
      say(status,'Loading the fictional test contact…');
      loading=(async()=>{
        const res=await raw('/__qa/identity',{credentials:'same-origin',cache:'no-store'});
        if(!res.ok)throw Error('Test contact unavailable');
        const info=await res.json();
        if(typeof info.email!=='string'||!/^campuspoolqa-[a-f0-9]{18}@students\.mituniversity\.edu\.in$/.test(info.email)||
           typeof info.phone!=='string'||!/^600000\d{4}$/.test(info.phone))throw Error('Invalid test contact');
        person=info;
        applyPerson();
        say(status,'Fictional email and mobile are ready. No messages will be sent.');
        return info;
      })().catch(()=>{
        say(status,'Couldn’t load your fictional details. Retry below. If that doesn’t work, reload the page to start a fresh test.');
        retry.hidden=false;
        return null;
      }).finally(()=>{loading=null;});
    }
    return loading;
  }
  function showNext(){
    if(!welcome||!nextPanel)return;
    welcome.hidden=!!signedIn;
    nextPanel.hidden=!signedIn;
  }
  function useCode(group,code){
    if(!Object.hasOwn(capture,group))return;
    for(const id of capture[group].ids){
      const field=byId(id);
      if(field&&!field.disabled)fill(id,code);
    }
  }
  function sync(){
    const registration=byId('resumeRegistrationView');
    const notice=byId('resumeRegistrationNotice');
    const modal=byId('authModal');
    if(!registration||!notice||!modal)return;
    if(!shown(modal)){
      if(pendingActivationFocus&&signedIn){
        pendingActivationFocus=false;
        if(shown(byId('welcomePopModal')))window.closeWelcomePopScreen?.();
        const next=nextPanel?.querySelector('button');
        if(next)next.focus();
      }
      return;
    }
    if(!person&&!loading&&retry.hidden)getPerson();
    if(person)applyPerson();
    if(!shown(registration)){
      setHidden(refill,true);
      if(shown(byId('authStep2EmailOtp'))){
        if(pendingLoginFill){
          useCode('login',pendingLoginFill);
          pendingLoginFill=null;
        }
        const label='Verify fake code and sign in';
        say(byId('verifyEmailOtpBtn'),label);
        const info=byId('emailOtpInboxBanner')?.querySelector('p');
        say(info,codes.has('login')?'A fake sign-in code was filled. No email was sent.':'No fake sign-in code appeared. If you just verified email, wait for the resend timer. New test users should finish signup first.');
        const target=byId('emailOtpTargetDisplay');
        say(target?.previousElementSibling,'Fictional sign-in code');
        const targetNote=target?.parentElement.querySelector('p');
        say(targetNote,'Use the fictional code below. Do not check your inbox.');
        say(guide,codes.has('login')?'Sign in · Select '+label+'.':'Sign in · No fake code yet. Wait for Resend OTP, or go back to signup.');
      }else{
        say(guide,'Sign in · Use the fictional email below, or choose New Account.');
      }
      return;
    }
    const s=notice.textContent||'';
    const verification=shown(byId('resumeVerification'));
    const emailDone=byId('resumeEmailStatus').textContent.includes('verified');
    const mobileDone=byId('resumePhoneStatus').textContent.includes('verified');
    if(emailDone)codes.delete('email');
    if(mobileDone)codes.delete('sms');
    if(!verification){
      say(guide,'Step 1 of 3 · Save the fictional contacts to start.');
    }else if(emailDone&&mobileDone){
      say(guide,'Step 3 of 3 · Choose a department and select Activate account.');
    }else{
      const next=emailDone?'Send the fake SMS code.':mobileDone?'Send the fake email code.':'Choose either email or mobile to verify first.';
      say(guide,'Step 2 of 3 · '+next);
    }
    for(const [old,msg] of [
      ['Enter your university email and mobile number to start','Your fictional contacts are supplied here. Select Save contacts, or recover an earlier test below.'],
      ['Email code requested. Check your university inbox.',codes.has('email')?'Fake email code filled. Select Verify email to continue.':'No fake email code appeared. Wait for the resend limit, then request another code.'],
      ['SMS code requested. Check your mobile.',codes.has('sms')?'Fake SMS code filled. Select Verify mobile to continue.':'No fake SMS code appeared. Wait for the resend limit, then request another code.'],
      ['If recovery is possible, a code has been requested. Check the selected contact.',
        codes.has('recovery')?'Fake recovery code filled. Select Recover saved registration.':'No fake recovery code filled. Choose the contact you verified earlier, or start a new test.'],
      ['Email verified. Verify your mobile number to continue.','Email verified. Next: send the fake SMS code and verify mobile.'],
      ['Mobile verified. Verify your university email to continue.','Mobile verified. Next: send the fake email code and verify email.'],
      ['Registration could not be completed.','This test step couldn’t finish. Check the details and try again.'],
    ]){
      if(s.startsWith(old)){say(notice,msg);break;}
    }
    const canRefill=(verification&&[...codes.keys()].some(k=>k==='email'||k==='sms')||codes.has('recovery'))&&/incorrect|invalid|not match|wait|try again/i.test(s)&&!/too many incorrect|expired/i.test(s);
    setHidden(refill,!canRefill);
  }

  window.fetch=async function(input,init){
    const response=await raw(input,init);
    const url=sameOriginUrl(input);
    if(url?.origin!==location.origin)return response;
    if(url.pathname==='/api/mobility/intents/cancel'&&response.ok){
      say(byId('cpQaMapResult'),'Test travel request cancelled. You can create another.');
    }else if(url.pathname==='/api/mobility/intents'&&response.ok){
      say(byId('cpQaMapResult'),'');
    }
    if(!url.pathname.startsWith('/api/auth/'))return response;
    const route=url.pathname.split('/').at(-1);
    if(route==='me'){signedIn=response.ok;showNext();}
    if(route==='logout'&&response.ok){signedIn=false;codes.clear();showNext();}
    if(response.ok){
      if(route==='register')pendingActivationFocus=true;
      const code=response.headers.get('X-CampusPool-QA-Code');
      const group=response.headers.get('X-CampusPool-QA-Field');
      if(/^\d{6}$/.test(code||'')&&Object.hasOwn(capture,group)){
        codes.set(group,code);
        // The legacy sign-in controller clears its OTP on transition. Apply it once after its form is shown.
        if(group==='login'){pendingLoginFill=code;requestAnimationFrame(sync);}
        else for(const id of capture[group].ids)fill(id,code);
        say(status,'Fake code filled. Next: '+capture[group].next+'. Nothing was sent.');
      }else if(route==='send-email-otp'||route==='send-phone-otp'||route==='login-request'){
        const missing=route==='send-email-otp'?'email':route==='send-phone-otp'?'sms':'login';
        codes.delete(missing);
        if(missing==='login')pendingLoginFill=null;
        for(const id of capture[missing].ids)fill(id,'');
        say(status,'No fake code appeared. Wait before requesting another test code.');
      }else if(route==='registration-recovery-request'){
        codes.delete('recovery');
        fill('resumeRecoveryCode','');
        say(status,'No fake recovery code filled. Recover using a contact you verified earlier, or start a new test.');
      }
      if(route==='registration-recovery-verify'){codes.delete('recovery');say(status,'Test registration recovered. Complete the remaining contact below.');}
      if(route==='registration-start'||route==='registration-contacts')say(status,'Fictional contacts saved. Choose which contact to verify below.');
      if(route==='verify-email-otp'||route==='verify-phone-otp')say(status,'Verification complete for this contact. Follow the next step below.');
    }else if(response.status===429){
      say(status,'Please wait before requesting a new code. No message was sent.');
    }
    return response;
  };
  function button(label,run,primary=false){
    const b=document.createElement('button');
    b.type='button';
    b.textContent=label;
    b.className=primary?'cp-qa-btn cp-qa-primary':'cp-qa-btn';
    b.addEventListener('click',async()=>{
      if(b.disabled)return;
      b.disabled=true;
      try{await run();}catch{say(status,'This test step couldn’t finish. Reload and try again.');}
      finally{b.disabled=false;}
    });
    return b;
  }
  window.addEventListener('DOMContentLoaded',()=>{
    const banner=document.createElement('aside');
    banner.id='cpQaBanner';
    banner.setAttribute('aria-label','CampusPool QA mode');
    const intro=document.createElement('strong');
    intro.textContent='CampusPool QA preview';
    const info=document.createElement('p');
    info.textContent='Fictional records only. We supply the contacts and codes. No texts or emails are sent.';
    welcome=button('Start test signup',()=>{
      const initial=byId('welcomeRegisterBtn');
      // Use the existing explicit welcome action even before its delayed modal opens.
      // It records the visit and prevents a late welcome overlay from blocking signup.
      if(initial)initial.click();
      else window.openAuthModal?.('register');
    },true);
    const welcomeRegister=byId('welcomeRegisterBtn');
    if(welcomeRegister) {
      const copy=document.createElement('p');
      copy.className='cp-qa-welcome';
      copy.textContent='This is the QA preview. Start with the test account below. Don’t enter personal information.';
      welcomeRegister.before(copy);
      welcomeRegister.textContent='Start test signup';
    }
    nextPanel=document.createElement('section');
    nextPanel.id='cpQaNext';
    nextPanel.hidden=true;
    const next=document.createElement('strong');
    next.setAttribute('role','status');
    next.textContent='Test account ready. Next: save a pickup and drop-off.';
    nextPanel.append(next,button('Go to pickup and drop-off',()=>{
      const area=byId('mobilityIntentPanel');
      if(!shown(area))throw Error('Travel request not ready');
      area.scrollIntoView({behavior:'smooth',block:'center'});
      byId('mobilityPickPickup')?.focus({preventScroll:true});
    },true));
    banner.append(intro,info,welcome,nextPanel);
    document.body.prepend(banner);
    const mapResult=document.createElement('p');
    mapResult.id='cpQaMapResult';
    mapResult.setAttribute('role','status');
    byId('mobilityStatus')?.after(mapResult);
    showNext();

    const style=document.createElement('style');
    style.textContent=`
      #campusLocateMeBtn,#gpsDriverBroadcastBtn,#gpsPassengerShareLocationBtn{display:none!important}
      #cpQaBanner,.cp-qa-panel{background:#f1f5f9;border:1px solid #94a3b8;color:#0f172a;border-radius:8px;padding:12px 16px}
      #cpQaBanner{display:flex;gap:8px 16px;flex-wrap:wrap;align-items:center;margin:8px 12px}
      #cpQaBanner p,.cp-qa-panel p{margin:0;font-size:.9rem;line-height:1.45}
      #cpQaNext:not([hidden]){display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .cp-qa-panel{display:grid;gap:8px;margin-block:0 12px}
      #cpQaMapResult:not(:empty){color:#0f172a;background:#f1f5f9;padding:8px 10px;border-radius:4px}
      .cp-qa-panel details{border-top:1px solid #94a3b8;padding-top:6px}
      .cp-qa-panel summary{cursor:pointer;font-weight:650}
      .cp-qa-panel details p{margin:6px 0}
      .cp-qa-btn{border:1px solid #64748b;border-radius:6px;padding:7px 10px;background:#fff;color:#0f172a;font-size:.9rem;font-weight:650;cursor:pointer}
      .cp-qa-btn.cp-qa-primary{background:#0f172a;color:#fff}
      .cp-qa-btn:focus-visible,#resumeRegistrationNotice:focus-visible{outline:3px solid #2563eb;outline-offset:2px}
      #resumeRegistrationNotice{position:sticky;top:0;z-index:2;background:#fef3c7;color:#1c1917;border-left:4px solid #a16207;border-radius:4px;padding:8px 10px;line-height:1.4}
      #resumeRegistrationView input[readonly],#authSignInView input[readonly]{color:#334155;background:#e2e8f0}
      #authModal .cp-qa-welcome{color:#334155}
      #cpQaBanner [hidden],.cp-qa-panel [hidden]{display:none!important}
    `;
    document.head.append(style);
    const form=byId('authForm');
    registerTab=byId('tabAuthRegister');
    if(!form||!registerTab)return;
    for(const id of contactIds){
      const field=byId(id);
      if(field){field.readOnly=true;field.autocomplete='off';}
    }
    const signin=byId('authSignInView');
    say(signin?.querySelector('p'),'Sign in with the fictional email supplied for this browser. No real email is sent.');
    say(signin?.querySelector('label[for=inputLoginIdentifier]'),'Fictional test email');
    const signinId=byId('inputLoginIdentifier');
    if(signinId)signinId.placeholder='Assigned automatically';
    const auth=byId('authModal');
    const panel=document.createElement('section');
    panel.className='cp-qa-panel';
    panel.setAttribute('aria-label','Test signup steps');
    guide=document.createElement('strong');
    guide.textContent='Test account';
    status=document.createElement('p');
    status.setAttribute('role','status');
    status.setAttribute('aria-live','polite');
    status.textContent='This preview uses fictional contacts.';
    retry=button('Retry loading test details',getPerson);
    retry.hidden=true;
    refill=button('Refill the fake code',()=>{
      for(const [k,c] of codes)useCode(k,c);
      say(status,'Fake code filled again. Choose the corresponding Verify button.');
    });
    refill.hidden=true;
    const tools=document.createElement('details');
    const heading=document.createElement('summary');
    heading.textContent='Test a lost session';
    const explanation=document.createElement('p');
    explanation.textContent='Use this after verifying one contact. It keeps that test registration and lets you try recovery from the sign-up screen.';
    const forget=button('Simulate losing the app session',async()=>{
      const result=await raw('/__qa/forget-app-session',{method:'POST',credentials:'same-origin'});
      if(!result.ok)throw Error('Could not clear');
      location.reload();
    });
    tools.append(heading,explanation,forget);
    panel.append(guide,status,retry,refill,tools);
    form.prepend(panel);

    byId('resumeRecoveryChannel')?.addEventListener('change',()=>{
      codes.delete('recovery');
      fill('resumeRecoveryCode','');
      if(person)applyPerson();
      say(status,'Recovery contact selected. Request a fake code for the contact you already verified.');
    });
    form.addEventListener('click',e=>{
      if(!(e.target instanceof Element))return;
      const button=e.target.closest('button');
      if(!['resumeSaveContacts','resumeRecoverySend','resumeRecoveryVerify','proceedToLoginOtpBtn'].includes(button?.id))return;
      if(!person){
        e.preventDefault();
        e.stopImmediatePropagation();
        getPerson();
      }else{
        applyPerson();
        if(button.id==='resumeSaveContacts')say(status,'Saving fictional contacts…');
      }
    },true);
    const toast=byId('toastMessage');
    if(toast)new MutationObserver(()=>{
      if(shown(byId('authStep2EmailOtp'))&&/registered (email|campus)|check (your|its) inbox/i.test(toast.textContent)){
        say(toast,codes.has('login')?'Fake sign-in code filled. Nothing was sent.':'No fake sign-in code appeared. Wait for the resend timer, or finish test signup.');
      }
      if(/^Seat booked with .+WhatsApp\./.test(toast.textContent))say(toast,'Test seat reserved. View My Bookings to review or cancel.');
      if(/^Ride posted and saved to campus database!/.test(toast.textContent))say(toast,'Test ride published. View My Bookings → As Driver to manage it.');
    }).observe(toast,{childList:true,characterData:true,subtree:true});
    new MutationObserver(sync).observe(auth,{subtree:true,attributes:true,attributeFilter:['class','hidden','aria-selected','aria-busy'],childList:true,characterData:true});
    sync();
  },{once:true});
})();
