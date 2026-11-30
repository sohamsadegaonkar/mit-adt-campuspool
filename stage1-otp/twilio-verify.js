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
function createVerifyProvider({env=process.env,fetchImpl=globalThis.fetch}={}) {
  const configured=()=>isConfigured(env);
  const allowed=phone=>configured()&&PHONE.test(phone)&&phone===env.TWILIO_VERIFY_TRIAL_PHONE;
  const bound=(p,phone)=>p?.service_sid===env.TWILIO_VERIFY_SERVICE_SID&&
    p.account_sid===env.TWILIO_VERIFY_ACCOUNT_SID&&p.to==='+91'+phone&&p.channel==='sms';
  async function request(path,body) {
    const response=await fetchImpl(BASE+'/'+env.TWILIO_VERIFY_SERVICE_SID+'/'+path,{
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
    service:()=>env.TWILIO_VERIFY_SERVICE_SID,
    async start(phone) {
      if(!allowed(phone))throw Error('VERIFY_NOT_AVAILABLE');
      const {payload:p}=await request('Verifications',{To:'+91'+phone,Channel:'sms'});
      const createdAt=Date.parse(p?.date_created);
      if(!bound(p,phone)||p.status!=='pending'||!VERIFICATION.test(p.sid)||!Number.isFinite(createdAt)){
        throw Error('VERIFY_SEND_UNAVAILABLE');
      }
      return {sid:p.sid,createdAt};
    },
    async check(phone,sid,code) {
      if(!allowed(phone)||!VERIFICATION.test(sid)||typeof code!=='string'||!/^[0-9]{6}$/.test(code))throw Error('VERIFY_NOT_AVAILABLE');
      const {httpStatus,payload:p}=await request('VerificationCheck',{VerificationSid:sid,Code:code});
      if(httpStatus===404)return 'unavailable'; // Approved, expired and exhausted can all return 404.
      if(httpStatus||!bound(p,phone)||p.sid!==sid)throw Error('VERIFY_CHECK_UNAVAILABLE');
      if(p.status==='approved')return 'approved';
      if(p.status==='pending')return 'invalid';
      if(['canceled','expired','deleted','max_attempts_reached','failed'].includes(p.status))return 'unavailable';
      throw Error('VERIFY_CHECK_UNAVAILABLE');
    }
  };
}
module.exports={createVerifyProvider,isConfigured,selected,VERIFICATION};
