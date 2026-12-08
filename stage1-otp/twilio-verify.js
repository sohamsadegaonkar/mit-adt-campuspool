'use strict';

const BASE='https://verify.twilio.com/v2/Services';
const SERVICE=/^VA[0-9a-f]{32}$/i;
const ACCOUNT=/^AC[0-9a-f]{32}$/i;
const VERIFICATION=/^VE[0-9a-f]{32}$/i;
const PHONE=/^[6-9][0-9]{9}$/;

function selected(env=process.env) {return env.SMS_PROVIDER==='twilio_verify';}
function isConfigured(env=process.env) {
  return selected(env)&&env.APP_ENV==='staging'&&env.AUTH_OTP_BACKEND==='postgres'&&
    ACCOUNT.test(env.TWILIO_VERIFY_ACCOUNT_SID||'')&&SERVICE.test(env.TWILIO_VERIFY_SERVICE_SID||'')&&
    /^[0-9a-f]{32}$/i.test(env.TWILIO_VERIFY_AUTH_TOKEN||'')&&PHONE.test(env.TWILIO_VERIFY_TRIAL_PHONE||'');
}
function configuredService(env,scope){
  if(!isConfigured(env))return undefined;
  const ordinary=env.TWILIO_VERIFY_SERVICE_SID;
  if(scope==='signup')return ordinary;
  if(scope!=='draft'&&scope!=='recovery')return undefined;
  const draft=env.TWILIO_VERIFY_DRAFT_SERVICE_SID;
  const recovery=env.TWILIO_VERIFY_RECOVERY_SERVICE_SID;
  const scopes=[ordinary,draft,recovery];
  if(!scopes.every(sid=>typeof sid==='string'&&SERVICE.test(sid))||
      new Set(scopes.map(sid=>sid.toLowerCase())).size!==scopes.length)
    return undefined;
  return scope==='draft'?draft:recovery;
}
function createVerifyProvider({env=process.env,fetchImpl=globalThis.fetch,scope='signup'}={}) {
  // Signup keeps its existing service and configuration gate. The two
  // draft routes opt in together, only with three distinct provider scopes.
  const service=()=>configuredService(env,scope);
  const configured=()=>!!service();
  const allowed=phone=>configured()&&PHONE.test(phone)&&phone===env.TWILIO_VERIFY_TRIAL_PHONE;
  const bound=(p,phone,serviceSid)=>p?.service_sid===serviceSid&&
    p.account_sid===env.TWILIO_VERIFY_ACCOUNT_SID&&p.to==='+91'+phone&&p.channel==='sms';
  async function request(serviceSid,path,body) {
    const response=await fetchImpl(BASE+'/'+serviceSid+'/'+path,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{authorization:'Basic '+Buffer.from(env.TWILIO_VERIFY_ACCOUNT_SID+':'+env.TWILIO_VERIFY_AUTH_TOKEN).toString('base64'),
        accept:'application/json','content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams(body)
    });
    if(!response.ok)return {httpStatus:response.status};
    return {payload:await response.json()};
  }
  return {
    selected:()=>selected(env),configured,allowed,
    service,
    async start(phone) {
      const serviceSid=service();
      if(!serviceSid||!allowed(phone))throw Error('VERIFY_NOT_AVAILABLE');
      const {payload:p}=await request(serviceSid,'Verifications',{To:'+91'+phone,Channel:'sms'});
      const createdAt=Date.parse(p?.date_created);
      if(!bound(p,phone,serviceSid)||p.status!=='pending'||!VERIFICATION.test(p.sid)||!Number.isFinite(createdAt)){
        throw Error('VERIFY_SEND_UNAVAILABLE');
      }
      return {sid:p.sid,createdAt};
    },
    async check(phone,sid,code) {
      const serviceSid=service();
      if(!serviceSid||!allowed(phone)||!VERIFICATION.test(sid)||typeof code!=='string'||!/^[0-9]{6}$/.test(code))throw Error('VERIFY_NOT_AVAILABLE');
      const {httpStatus,payload:p}=await request(serviceSid,'VerificationCheck',{VerificationSid:sid,Code:code});
      if(httpStatus===404)return 'unavailable'; // Approved, expired and exhausted can all return 404.
      if(httpStatus||!bound(p,phone,serviceSid)||p.sid!==sid)throw Error('VERIFY_CHECK_UNAVAILABLE');
      if(p.status==='approved')return 'approved';
      if(p.status==='pending')return 'invalid';
      if(['canceled','expired','deleted','max_attempts_reached','failed'].includes(p.status))return 'unavailable';
      throw Error('VERIFY_CHECK_UNAVAILABLE');
    }
  };
}
module.exports={createVerifyProvider,isConfigured,selected,VERIFICATION};
