'use strict';
(() => {
  const el=id=>document.getElementById(id);
  const panel=el('resumeRegistrationView');
  if(!panel)return;
  const notice=el('resumeRegistrationNotice');
  let generation=0,mode='signin',draft=null,busy=false,enabled=false;
  const recovery=el('resumeRecovery');
  const recoveryNotice=el('resumeRecoveryNotice');
  const buttons=[...panel.querySelectorAll('button'),...recovery.querySelectorAll('button')];
  let recoveryRequested=false;
  let recoveryContact=null;
  function feedback(node,message,tone){
    node.dataset.tone=tone;
    node.textContent=message;
  }
  const recoverySay=(message,tone='info')=>feedback(recoveryNotice,message,tone);
  function inferRecoveryContact(target){
    if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target))return {channel:'email',target};
    if(!/^[+0-9 ()-]+$/.test(target))return null;
    const phone=target.replace(/[ ()-]/g,'');
    return /^(?:\+91)?\d{10}$/.test(phone)?{channel:'sms',target:phone.slice(-10)}:null;
  }
  function resetRecoveryCode(){
    recoveryRequested=false;
    recoveryContact=null;
    el('resumeRecoveryCode').value='';
    show('resumeRecoveryCodeStep',false);
  }
  function closeRecovery(){
    if(recovery.open)recovery.close();
    recoveryRequested=false;
    el('resumeRecoveryTarget').value='';
    el('resumeRecoveryTarget').removeAttribute('aria-invalid');
    resetRecoveryCode();
    recoverySay('');
  }
  const value=id=>el(id).value.trim();
  const show=(id,visible)=>el(id).classList.toggle('hidden',!visible);
  const say=(message,tone='info')=>feedback(notice,message,tone);
  const statusText=(id,verified,label)=>{
    const node=el(id);
    node.textContent=label+(verified?' verified ✓':' pending');
    node.classList.toggle('text-emerald-400',verified);
    node.classList.toggle('text-amber-300',!verified);
  };
  function contactsDirty(){
    return !!draft&&(value('resumeEmail').toLowerCase()!==draft.email||value('resumePhone')!==draft.phone);
  }
  function contactMessage(state){
    if(!state)return 'Enter your university email and mobile number to start.';
    if(state.emailVerified&&state.phoneVerified)return 'Both contacts are verified. Complete your profile to activate your account.';
    if(state.emailVerified)return 'Email verified. Verify your mobile number to continue.';
    if(state.phoneVerified)return 'Mobile verified. Verify your university email to continue.';
    return 'Contacts saved. Choose email or mobile to verify first.';
  }
  function controls(){
    const dirty=contactsDirty();
    for(const button of buttons)button.disabled=busy;
    el('resumeFinalize').disabled=busy||dirty||!draft?.emailVerified||!draft?.phoneVerified;
    for(const [channel,verified] of [['Email',draft?.emailVerified],['Phone',draft?.phoneVerified]]){
      el('resumeSend'+channel).disabled=busy||dirty||!draft||!!verified;
      el('resumeVerify'+channel).disabled=busy||dirty||!draft||!!verified;
      el('resume'+channel+'Code').disabled=busy||dirty||!draft||!!verified;
    }
    el('resumeRecoveryVerify').disabled=busy||!recoveryRequested||!/^\d{6}$/.test(value('resumeRecoveryCode'));
    panel.setAttribute('aria-busy',String(busy));
    recovery.setAttribute('aria-busy',String(busy));
    for(const id of ['resumeRecoveryTarget','resumeRecoveryCode'])el(id).disabled=busy;
  }
  function render(state){
    draft=state||null;
    show('resumeVerification',!!draft);
    show('resumeRecoveryOpen',!draft);
    el('resumeSaveContacts').textContent=draft?'Update contacts':'Save contacts';
    if(draft){
      el('resumeEmail').value=draft.email;
      el('resumePhone').value=draft.phone;
      statusText('resumeEmailStatus',draft.emailVerified,'Email');
      statusText('resumePhoneStatus',draft.phoneVerified,'Mobile');
      el('resumeEmailCode').value='';
      el('resumePhoneCode').value='';
    }
    controls();
  }
  async function request(route,body={}){
    const response=await fetch('/api/auth/'+route,{method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-Registration-Request':'1'},body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(15000)});
    let data;
    try{data=await response.json();}catch{throw Error('Registration service unavailable.');}
    if(!response.ok)throw Error(data.message||'Registration could not be completed.');
    return data;
  }
  async function refresh(){
    const result=await request('registration-status');
    return result.registration;
  }
  function clearSensitive(){
    for(const id of ['resumeEmail','resumePhone','resumeEmailCode','resumePhoneCode','resumeName','resumeRecoveryTarget','resumeRecoveryCode'])
      el(id).value='';
    for(const id of ['resumeEmail','resumePhone'])el(id).removeAttribute('aria-invalid');
    draft=null;
  }
  function setMode(next){
    const revision=++generation;
    closeRecovery();
    mode=next;
    if(next!=='register'){
      panel.classList.add('hidden');
      clearSensitive();
      busy=false;controls();
      return;
    }
    // Do not allow legacy submission while discovering the new server feature.
    el('authRegisterView').classList.add('hidden');
    el('authStepIndicator').classList.add('hidden');
    panel.classList.remove('hidden');
    busy=true;controls();
    show('resumeRegistrationDetails',false);show('resumeVerification',false);show('resumeRecoveryOpen',false);
    say('Checking saved registration…');
    (async()=>{
      try{
        const response=await fetch('/api/auth/registration-config',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw Error('Registration configuration unavailable.');
        const config=await response.json();
        if(revision!==generation)return;
        if(config.enabled===false){
          enabled=false;
          el('tabAuthRegister').setAttribute('aria-controls','authRegisterView');
          panel.classList.add('hidden');
          el('authRegisterView').classList.remove('hidden');
          el('authStepIndicator').classList.remove('hidden');
          return;
        }
        if(config.enabled!==true)throw Error('Registration configuration unavailable.');
        enabled=true;
        el('tabAuthRegister').setAttribute('aria-controls','resumeRegistrationView');
        const state=await refresh();
        if(revision!==generation)return;
        show('resumeRegistrationDetails',true);
        render(state);
        say(contactMessage(state));
        const next=!state?'resumeEmail':state.emailVerified&&state.phoneVerified?'resumeName':
          state.emailVerified?'resumeSendPhone':state.phoneVerified?'resumeSendEmail':'resumeVerification';
        busy=false;controls();
        const target=el(next);
        if(next==='resumeVerification')target.setAttribute('tabindex','-1');
        target.focus();
      }catch(e){
        if(revision===generation)say('Could not load registration. Switch tabs and try again.','error');
      }finally{if(revision===generation){busy=false;controls();}}
    })();
  }
  function action(id,fn,isRecovery=false){
    el(id).addEventListener('click',async()=>{
      if(busy||!enabled||mode!=='register'||recovery.open!==isRecovery)return;
      const revision=generation;
      busy=true;controls();
      const active=()=>revision===generation&&mode==='register';
      if(isRecovery)recoverySay(id==='resumeRecoverySend'?'Requesting a recovery code…':'Checking your recovery code…');
      else say('Working on your signup…');
      try{await fn(active);}
      catch(e){
        if(!active())return;
        if(isRecovery){recoverySay(e.message||'Recovery could not be completed. Try again.','error');return;}
        say(e.message||'Registration could not be completed.','error');
        // A response may have been lost after commit. Refresh without resending.
        try{const state=await refresh();if(active()){if(state)render(state);else if(draft){clearSensitive();render(null);say('Saved registration is no longer available here. Recover it using a previously verified contact.');}}}catch{}
      }finally{if(active()){busy=false;controls();}}
    });
  }
  for(const id of ['resumeEmail','resumePhone'])el(id).addEventListener('input',()=>{
    el(id).removeAttribute('aria-invalid');
    controls();
    if(contactsDirty())say('Save changed contacts before requesting or verifying another code.');
  });
  function enterContacts(){
    const email=value('resumeEmail'),phone=value('resumePhone');
    const invalidEmail=!email||el('resumeEmail').validity.typeMismatch;
    const invalidPhone=!/^[0-9]{10}$/.test(phone);
    el('resumeEmail').setAttribute('aria-invalid',String(invalidEmail));
    el('resumePhone').setAttribute('aria-invalid',String(invalidPhone));
    if(invalidEmail||invalidPhone){
      say(invalidEmail?'Enter your university email.':'Enter your 10-digit mobile number.','error');
      el(invalidEmail?'resumeEmail':'resumePhone').focus();
      return null;
    }
    return {email,phone};
  }
  const emailBody=()=>({email:draft.email,phone:draft.phone});
  action('resumeSaveContacts',async active=>{
    const contacts=enterContacts();
    if(!contacts)return;
    const data=await request(draft?'registration-contacts':'registration-start',contacts);
    if(active()){render(data.registration);say(contactMessage(data.registration),'success');}
  });
  action('resumeSendEmail',async active=>{
    await request('send-email-otp',emailBody());
    if(active())say('Email code requested. Check your university inbox.');
  });
  action('resumeSendPhone',async active=>{
    await request('send-phone-otp',{phone:draft.phone});
    if(active())say('SMS code requested. Check your mobile.');
  });
  action('resumeVerifyEmail',async active=>{
    const data=await request('verify-email-otp',{email:draft.email,otp:value('resumeEmailCode'),isLoginFlow:false});
    if(active()){render(data.registration);say(contactMessage(data.registration),'success');}
  });
  action('resumeVerifyPhone',async active=>{
    const data=await request('verify-phone-otp',{phone:draft.phone,otp:value('resumePhoneCode')});
    if(active()){render(data.registration);say(contactMessage(data.registration),'success');}
  });
  el('resumeRecoveryOpen').addEventListener('click',()=>{
    if(busy||!enabled||mode!=='register'||draft||recovery.open)return;
    closeRecovery();
    recovery.showModal();
    el('resumeRecoveryTarget').focus();
  });
  el('resumeRecoveryBack').addEventListener('click',()=>{if(!busy)closeRecovery();});
  recovery.addEventListener('keydown',event=>{
    // Native dialog owns focus containment; don't let the underlying modal handle Tab or Escape.
    if(event.key==='Tab')event.stopPropagation();
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!busy)closeRecovery();}
  });
  recovery.addEventListener('cancel',event=>{event.preventDefault();if(!busy)closeRecovery();});
  el('resumeRecoveryTarget').addEventListener('input',()=>{
    if(!recovery.open)return;
    el('resumeRecoveryTarget').removeAttribute('aria-invalid');
    resetRecoveryCode();recoverySay('');controls();
  });
  el('resumeRecoveryCode').addEventListener('input',controls);
  action('resumeRecoverySend',async active=>{
    const contact=inferRecoveryContact(value('resumeRecoveryTarget'));
    resetRecoveryCode();controls();
    if(!contact){
      el('resumeRecoveryTarget').setAttribute('aria-invalid','true');
      recoverySay('Enter the email address or 10-digit mobile number you previously verified.','error');
      busy=false;controls();el('resumeRecoveryTarget').focus();return;
    }
    await request('registration-recovery-request',contact);
    if(active()){
      recoveryContact=contact;
      recoveryRequested=true;
      show('resumeRecoveryCodeStep',true);
      recoverySay('If that contact can be used to resume a signup, a code will be sent. Enter it below.');
      requestAnimationFrame(()=>{if(active()&&recovery.open)el('resumeRecoveryCode').focus();});
    }
  },true);
  action('resumeRecoveryVerify',async active=>{
    if(!recoveryRequested||!recoveryContact||!/^\d{6}$/.test(value('resumeRecoveryCode')))return;
    const data=await request('registration-recovery-verify',{...recoveryContact,otp:value('resumeRecoveryCode')});
    if(active()){
      closeRecovery();
      render(data.registration);
      say('Signup restored. '+contactMessage(data.registration),'success');
      const next=draft.emailVerified&&draft.phoneVerified?'resumeName':draft.emailVerified?'resumeSendPhone':'resumeSendEmail';
      busy=false;controls();el(next).focus();
    }
  },true);
  action('resumeFinalize',async active=>{
    await request('register',{name:value('resumeName'),dept:value('resumeDept')});
    if(!active())return;
    if(typeof window.refreshSession!=='function'||!(await window.refreshSession()))
      throw Error('Account completion could not be confirmed. Sign in with your verified contact.');
    if(!active())return;
    window.renderUserHeader?.();
    await window.syncUserBookings?.();
    await window.syncLiveRides?.();
    window.closeAuthModal?.();
    window.showToast?.('Campus account verified and registered successfully.','✅');
  });
  const oldDept=el('inputStudentDept');
  if(oldDept)for(const option of oldDept.options)el('resumeDept').append(option.cloneNode(true));
  window.CampusRegistrationUI={setMode};
  if(el('tabAuthRegister')?.getAttribute('aria-selected')==='true')setMode('register');
})();
