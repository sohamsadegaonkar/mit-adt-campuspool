'use strict';
(() => {
  const raw=window.fetch.bind(window);
  const sameOriginUrl=value=>{try{return new URL(typeof value==='string'?value:value?.url,location.href);}catch{return null;}};
  const byId=id=>document.getElementById(id);
  const shown=node=>node&&!node.hidden&&!node.closest('[hidden], .hidden');
  const capture={
    email:{route:'send-email-otp',field:'resumeEmailCode',verify:'resumeVerifyEmail',panel:'resumeRegistrationView'},
    sms:{route:'send-phone-otp',field:'resumePhoneCode',verify:'resumeVerifyPhone',panel:'resumeRegistrationView'},
    recovery:{route:'registration-recovery-request',field:'resumeRecoveryCode',panel:'resumeRegistrationView'},
    login:{route:'login-request',field:'inputEmailOtp',verify:'verifyEmailOtpBtn',panel:'authStep2EmailOtp'},
  };
  const contactIds=['resumeEmail','resumePhone','inputStudentEmail','inputStudentPhone','inputLoginIdentifier','resumeRecoveryTarget'];
  const pending=new Map();
  const cooldowns=new Map();
  const codeUnavailable=new Set();
  const sendButtons={proceedToLoginOtpBtn:'login-request',resendEmailOtpBtn:'login-request',resumeSendEmail:'send-email-otp',resumeSendPhone:'send-phone-otp',resumeRecoverySend:'registration-recovery-request'};
  const fallback='Could not verify automatically. Return to the previous step and try again.';
  let person=null,loading=null,revision=0,activeView=null,status,retry;
  let signInPause=null,signInTimer=null,loginCodeFilled=false;
  const signInLimited='Sign-in code requests are temporarily limited.';
  function syncSignInPause(){
    const pane=byId('authSignInView');
    const trigger=byId('proceedToLoginOtpBtn');
    const notice=byId('loginIdentifierError');
    if(!trigger||!notice)return;
    const left=signInPause?.until?Math.max(0,Math.ceil((signInPause.until-Date.now())/1000)):0;
    if(!left&&signInTimer!==null){clearInterval(signInTimer);signInTimer=null;}
    if(currentView()!=='login'||!shown(pane))return;
    if(left>0){
      if(!trigger.dataset.qaLoginPaused)trigger.dataset.qaLoginPaused='true';
      if(!trigger.disabled)trigger.disabled=true;
      say(trigger,'Continue in '+left+'s');
    }else{
      if(trigger.dataset.qaLoginPaused){
        delete trigger.dataset.qaLoginPaused;
        trigger.disabled=false;
      }
      if(!trigger.disabled)say(trigger,'Continue');
    }
    if(signInPause){
      say(notice,left>0?signInLimited+' When the timer ends, select Continue.':
        signInPause.until?'You can try signing in again now.':signInLimited+' Wait a moment, then select Continue to try again.');
      // auth's observer watches class attributes; even a no-op DOMTokenList
      // write can queue another observer turn. Change visibility only once.
      if(notice.classList.contains('hidden'))notice.classList.remove('hidden');
    }
  }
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
    const view=currentView();
    if(view==='login'){
      if(shown(byId('inputLoginIdentifier')))fill('inputLoginIdentifier',person.email);
      return;
    }
    if(view!=='register'||!shown(byId('resumeRegistrationDetails')))return;
    fill('resumeEmail',person.email);
    fill('resumePhone',person.phone);
    if(shown(byId('resumeRecovery')))fill('resumeRecoveryTarget',byId('resumeRecoveryChannel')?.value==='sms'?person.phone:person.email);
    if(!byId('resumeName')?.value.trim())fill('resumeName','CampusPool Test Student');
  }
  function getPerson(){
    if(person){applyPerson();return Promise.resolve(person);}
    if(!loading){
      setHidden(retry,true);
      say(status,'Preparing preview details…');
      loading=(async()=>{
        const res=await raw('/__qa/identity',{credentials:'same-origin',cache:'no-store'});
        if(!res.ok)throw Error('Test contact unavailable');
        const info=await res.json();
        if(typeof info.email!=='string'||!/^campuspoolqa-[a-f0-9]{18}@students\.mituniversity\.edu\.in$/.test(info.email)||
           typeof info.phone!=='string'||!/^600000\d{4}$/.test(info.phone))throw Error('Invalid test contact');
        person=info;
        applyPerson();
        say(status,'');
        return info;
      })().catch(()=>{
        say(status,'Couldn’t load preview details. Try again.');
        setHidden(retry,false);
        return null;
      }).finally(()=>{loading=null;});
    }
    return loading;
  }
  function clearCodes(){
    ++revision;
    pending.clear();
    codeUnavailable.clear();
    loginCodeFilled=false;
    const loginCode=byId('inputEmailOtp');
    if(loginCode?.readOnly)loginCode.value='';
  }
  function currentView(){
    if(!shown(byId('authModal')))return null;
    if(shown(byId('resumeRegistrationView')))return 'register';
    if(shown(byId('authSignInView'))||shown(byId('authStep2EmailOtp')))return 'login';
    return null;
  }
  function trackView(){
    const view=currentView();
    if(view!==activeView){
      clearCodes();
      activeView=view;
    }
    return view;
  }
  function sync(){
    const view=trackView();
    if(!view)return;
    // The underlying controller clears details during close/switch/reset.
    // Populate only the fictional assignment, before the next ordinary click.
    if(person&&(view==='login'||shown(byId('resumeRegistrationDetails'))))applyPerson();
    syncSignInPause();
    say(byId('resumeSendEmail'),'Verify email');
    say(byId('resumeSendPhone'),'Verify mobile');
    const notice=byId('resumeRegistrationNotice');
    if(shown(byId('resumeRegistrationView'))&&notice){
      const text=notice.textContent;
      const clean=[
        ['Enter your university email and mobile number to start','Review your details and continue.'],
        ['Email code requested.',codeUnavailable.has('email')?'No code is ready. Wait a moment and try again.':'Verifying your email…'],
        ['SMS code requested.',codeUnavailable.has('sms')?'No code is ready. Wait a moment and try again.':'Verifying your mobile…'],
        ['If recovery is possible, a code has been requested.','If a code is available, it will appear below.'],
      ].find(([prefix])=>text.startsWith(prefix));
      if(clean)say(notice,clean[1]);
    }
    if(view==='login'&&shown(byId('authStep2EmailOtp'))){
      const banner=byId('emailOtpInboxBanner'), target=byId('emailOtpTargetDisplay');
      const button=byId('resendEmailOtpBtn'), timer=byId('emailTimerText');
      const noCode=codeUnavailable.has('login'), failed=shown(byId('emailOtpError'));
      say(banner?.querySelector(':scope > div > span'),'Automatic sign-in');
      say(banner?.querySelector('p'),failed?'Sign-in didn’t finish. Try again when the button is available, or go back.':
        noCode?(button?.disabled?'No code is ready yet. Wait for the timer, then choose Try again. No email was sent.':
          'No code is ready yet. Choose Try again, or go back if you need to create a test account. No email was sent.'):
        loginCodeFilled?'Code filled automatically. Signing you in…':'Waiting for your test code. It will fill in below automatically.');
      say(target?.previousElementSibling,'Sign-in email');
      say(target?.parentElement?.querySelector('p'),'Preview only. No email is sent and there’s nothing to type.');
      say(button,'Try again');
      if(timer?.previousSibling?.nodeType===Node.TEXT_NODE&&timer.previousSibling.textContent!=='Try again in: '){
        timer.previousSibling.textContent='Try again in: ';
      }
    }
    for(const [group,record] of pending){
      const destination=capture[group];
      if(record.revision!==revision||record.view!==view){pending.delete(group);continue;}
      if(!shown(byId(destination.panel)))continue;
      const field=byId(destination.field);
      const verify=destination.verify&&byId(destination.verify);
      if(!field||(destination.verify&&!verify)){
        pending.delete(group);
        say(status,fallback);
        continue;
      }
      if(field.disabled||verify?.disabled)continue;
      // The ordinary form owns verification and progression. Consume before
      // triggering it so DOM changes and re-renders cannot submit twice.
      pending.delete(group);
      if(group==='login'){
        loginCodeFilled=true;
        // Changing an input's value alone is not a DOM mutation.
        requestAnimationFrame(sync);
        const error=byId('emailOtpError');
        if(error&&!error.classList.contains('hidden'))error.classList.add('hidden');
      }
      fill(destination.field,record.code);
      say(status,'');
      if(verify)verify.click();
    }
  }

  window.fetch=async function(input,init){
    const url=sameOriginUrl(input);
    const isAuth=url?.origin===location.origin&&url.pathname.startsWith('/api/auth/');
    const view=isAuth?trackView():null;
    const begun=revision;
    const signInStart=view==='login'&&shown(byId('authSignInView'));
    const response=await raw(input,init);
    if(url?.origin!==location.origin)return response;
    if(url.pathname==='/api/mobility/intents/cancel'&&response.ok){
      say(byId('cpQaMapResult'),'Travel request cancelled. You can create another.');
    }else if(url.pathname==='/api/mobility/intents'&&response.ok){
      say(byId('cpQaMapResult'),'');
    }
    if(!isAuth||trackView()!==view||begun!==revision||!view)return response;
    const route=url.pathname.split('/').at(-1);
    if(response.ok){
      if(route==='logout')clearCodes();
      const group=response.headers.get('X-CampusPool-QA-Field');
      const code=response.headers.get('X-CampusPool-QA-Code');
      if(Object.hasOwn(capture,group)&&capture[group].route===route&&
          view===(group==='login'?'login':'register')&&/^\d{6}$/.test(code||'')){
        codeUnavailable.delete(group);
        const record={code,revision:begun,view};
        pending.set(group,record);
        setTimeout(()=>{
          if(pending.get(group)!==record)return;
          pending.delete(group);
          if(trackView()===view&&begun===revision)say(status,fallback);
        },1500);
        // Wait for the legacy form to transition and for the ordinary
        // registration controller to enable its existing Verify control.
        requestAnimationFrame(sync);
      }else{
        for(const [group,entry] of Object.entries(capture))if(entry.route===route){
          pending.delete(group);
          codeUnavailable.add(group);
          if(group==='login')loginCodeFilled=false;
          fill(entry.field,'');
        }
      }
    }else if(response.status===429){
      const header=Number(response.headers.get('Retry-After'));
      let body;
      if(route==='login-request'&&signInStart){
        // The gateway normalizes auth errors; some limiters report seconds
        // in the JSON body instead of a Retry-After header.
        try{body=await response.clone().json();}catch{}
        if(trackView()!==view||begun!==revision)return response;
      }
      const wait=Math.max(0,...[header,Number(body?.retryAfter)].filter(n=>Number.isInteger(n)&&n>0&&n<=86400));
      if(wait)cooldowns.set(route,Date.now()+wait*1000);
      if(route==='login-request'&&signInStart){
        signInPause={until:wait?cooldowns.get(route):0,original:typeof body?.message==='string'?body.message:''};
        syncSignInPause();
        if(wait&&signInTimer===null)signInTimer=setInterval(syncSignInPause,250);
      }
      // Never retry on a timer or on re-opening the form.
      for(const [group,entry] of Object.entries(capture))if(entry.route===route){
        pending.delete(group);
        if(group==='login'){
          loginCodeFilled=false;
          codeUnavailable.add(group);
        }
        fill(entry.field,'');
      }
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
    const mapResult=document.createElement('p');
    mapResult.id='cpQaMapResult';
    mapResult.setAttribute('role','status');
    byId('mobilityStatus')?.after(mapResult);

    const style=document.createElement('style');
    style.textContent=`
      #campusLocateMeBtn,#gpsDriverBroadcastBtn,#gpsPassengerShareLocationBtn{display:none!important}
      #cpQaMapResult:not(:empty){color:#0f172a;background:#f1f5f9;padding:8px 10px;border-radius:4px}
      .cp-preview-note{margin:0 0 10px;color:#475569;font-size:.82rem;line-height:1.4}
      .cp-preview-note p{margin:0}
      #cpPreviewStatus:not(:empty){margin-top:4px}
      #resumeRegistrationView input[readonly],#authSignInView input[readonly]{color:#334155;background:#e2e8f0}
      #resumeEmailCode,#resumePhoneCode,#resumeVerifyEmail,#resumeVerifyPhone,#verifyEmailOtpBtn{display:none!important}
      #inputEmailOtp[readonly]{box-sizing:border-box;min-height:44px;color:#0f172a;background:#e2e8f0;border-color:#94a3b8}
      #inputEmailOtp[readonly]::placeholder{color:#475569;opacity:1}
    `;
    document.head.append(style);
    const form=byId('authForm');
    const auth=byId('authModal');
    if(!form||!auth)return;
    for(const id of contactIds){
      const field=byId(id);
      if(field){field.readOnly=true;field.autocomplete='off';}
    }
    const signin=byId('authSignInView');
    say(signin?.querySelector('p'),'Continue with the email shown below.');
    say(signin?.querySelector('label[for=inputLoginIdentifier]'),'Email address');
    const signinId=byId('inputLoginIdentifier');
    if(signinId){
      signinId.placeholder='Preparing email…';
      signinId.setAttribute('aria-describedby',((signinId.getAttribute('aria-describedby')||'')+' loginIdentifierError').trim());
    }
    byId('loginIdentifierError')?.setAttribute('role','status');
    const loginCode=byId('inputEmailOtp');
    if(loginCode){
      loginCode.readOnly=true;
      loginCode.type='password';
      loginCode.autocomplete='off';
      loginCode.placeholder='••••••';
      say(form.querySelector('label[for=inputEmailOtp]'),'Verification code');
      loginCode.addEventListener('keydown',event=>{
        if(event.key==='Enter'){event.preventDefault();event.stopImmediatePropagation();}
      },true);
    }

    const note=document.createElement('div');
    note.className='cp-preview-note';
    const privacy=document.createElement('p');
    privacy.textContent='Preview only. No texts or emails are sent. Do not enter personal details.';
    const storage=document.createElement('p');
    storage.id='cpPreviewAccountStorage';
    storage.textContent='Test accounts are saved only in this temporary preview. For another signup, use a fresh private browser session.';
    status=document.createElement('p');
    status.id='cpPreviewStatus';
    status.setAttribute('role','status');
    retry=button('Try again',getPerson);
    retry.hidden=true;
    note.append(privacy,storage,status,retry);
    form.prepend(note);
    for(const id of ['tabAuthRegister','tabAuthSignIn','switchToRegisterLink','switchToSignInLink',
      'backToStep1Btn','closeAuthModalBtn']){
      byId(id)?.addEventListener('click',()=>{clearCodes();say(status,'');},true);
    }
    byId('resumeRecoveryChannel')?.addEventListener('change',()=>{
      clearCodes();
      fill('resumeRecoveryCode','');
      if(person)applyPerson();
    });
    form.addEventListener('click',e=>{
      if(!(e.target instanceof Element))return;
      const id=e.target.closest('button')?.id;
      const route=sendButtons[id];
      if(!route&&!['resumeSaveContacts','resumeRecoveryVerify'].includes(id))return;
      const left=Math.ceil(((cooldowns.get(route)||0)-Date.now())/1000);
      if(id==='proceedToLoginOtpBtn'){
        if(left>0){
          e.preventDefault();
          e.stopImmediatePropagation();
          if(!signInPause)signInPause={until:cooldowns.get(route),original:''};
          syncSignInPause();
          if(signInTimer===null)signInTimer=setInterval(syncSignInPause,250);
          return;
        }
        signInPause=null;
      }
      if(left>0){
        e.preventDefault();
        e.stopImmediatePropagation();
        say(status,'Please wait '+left+' seconds and try again.');
        return;
      }
      say(status,'');
      if(!person){
        e.preventDefault();
        e.stopImmediatePropagation();
        getPerson();
      }else applyPerson();
    },true);
    getPerson();
    const toast=byId('toastMessage');
    if(toast)new MutationObserver(()=>{
      if(signInPause?.original&&toast.textContent===signInPause.original){
        say(toast,signInLimited);
      }
      if(shown(byId('authStep2EmailOtp'))&&/registered (email|campus)|check (your|its) inbox/i.test(toast.textContent)){
        say(toast,'Continue in the sign-in form.');
      }
      if(toast.textContent==='Campus account verified and registered successfully.'){
        say(toast,'Test account saved in this preview.');
      }
      if(/^Seat booked with .+WhatsApp\./.test(toast.textContent))say(toast,'Test seat reserved. View My Bookings to review or cancel.');
      if(/^Ride posted and saved to campus database!/.test(toast.textContent))say(toast,'Test ride published. View My Bookings → As Driver to manage it.');
    }).observe(toast,{childList:true,characterData:true,subtree:true});
    new MutationObserver(sync).observe(auth,{subtree:true,attributes:true,attributeFilter:['class','hidden','disabled','aria-selected','aria-busy'],childList:true,characterData:true});
    sync();
  },{once:true});
})();
