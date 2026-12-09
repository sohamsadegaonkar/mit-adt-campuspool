'use strict';
(() => {
  const fields={
    email:['resumeEmailCode','inputEmailOtp'],
    sms:['resumePhoneCode','inputPhoneOtp'],
    recovery:['resumeRecoveryCode'],
    login:['inputEmailOtp'],
  };
  const raw=window.fetch.bind(window);
  const sameOriginUrl=value=>{try{return new URL(typeof value==='string'?value:value?.url,location.href);}catch{return null;}};
  // No device-position path or outgoing navigation from the synthetic preview.
  Object.defineProperty(window,'__campusPoolQADevicePosition',{value:null,writable:false,configurable:false});
  const normalOpen=window.open.bind(window);
  window.open=(url,...args)=>sameOriginUrl(url)?.origin===location.origin?normalOpen(url,...args):null;
  window.addEventListener('click',e=>{
    const link=e.target instanceof Element?e.target.closest('a[href]'):null;
    if(link&&sameOriginUrl(link.href)?.origin!==location.origin){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  const byId=id=>document.getElementById(id);
  let status;
  function fill(id,value){
    const element=byId(id);
    if(!element)return;
    element.value=value;
    element.dispatchEvent(new Event('input',{bubbles:true}));
    element.dispatchEvent(new Event('change',{bubbles:true}));
  }
  window.fetch=async function(input,init){
    const response=await raw(input,init);
    const url=sameOriginUrl(input);
    if(response.ok&&url?.origin===location.origin&&url.pathname.startsWith('/api/auth/')){
      const code=response.headers.get('X-CampusPool-QA-Code');
      const group=response.headers.get('X-CampusPool-QA-Field');
      if(/^\d{6}$/.test(code||'')&&Object.hasOwn(fields,group)){
        for(const field of fields[group]) fill(field,code);
        if(status) status.textContent='Fake code filled. No text or email was sent.';
      }
    }
    return response;
  };
  function button(label,run){
    const b=document.createElement('button');
    b.type='button';b.textContent=label;b.className='cp-button';
    b.addEventListener('click',async()=>{
      b.disabled=true;
      try{await run();}catch{status.textContent='This QA step could not run. Refresh and try again.';}
      finally{b.disabled=false;}
    });
    return b;
  }
  window.addEventListener('DOMContentLoaded',()=>{
    const aside=document.createElement('aside');
    aside.setAttribute('aria-label','CampusPool QA mode');
    aside.className='p-3 text-sm bg-slate-900 text-white border border-sky-700';
    aside.textContent='CampusPool QA · Fictional records only. No real messages, maps or device location. Temporary test data.';
    document.body.prepend(aside);
    const style=document.createElement('style');
    style.textContent='#campusLocateMeBtn,#gpsDriverBroadcastBtn,#gpsPassengerShareLocationBtn{display:none!important}';
    document.head.append(style);
    const form=byId('authForm');
    if(!form)return;
    const panel=document.createElement('div');
    panel.className='p-2 text-xs bg-slate-800 text-slate-100';
    status=document.createElement('p');
    status.setAttribute('role','status');
    status.textContent='Use your assigned fictional contact, not a real one.';
    const identity=button('Use my fictional contact',async()=>{
      const answer=await raw('/__qa/identity',{credentials:'same-origin',cache:'no-store'});
      if(!answer.ok)throw Error('No case');
      const person=await answer.json();
      for(const id of ['resumeEmail','inputStudentEmail','inputLoginIdentifier','resumeRecoveryTarget'])fill(id,person.email);
      for(const id of ['resumePhone','inputStudentPhone'])fill(id,person.phone);
      for(const id of ['resumeName','inputStudentName'])fill(id,'CampusPool Test Student');
      status.textContent='Fictional applicant filled. Request a code and it will fill automatically.';
    });
    const forget=button('Simulate losing the app session',async()=>{
      const result=await raw('/__qa/forget-app-session',{method:'POST',credentials:'same-origin'});
      if(!result.ok)throw Error('Could not clear');
      location.reload();
    });
    panel.append(status,identity,forget);
    form.prepend(panel);
  },{once:true});
})();
