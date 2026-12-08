'use strict';
// Drop-in PostgreSQL-backed auth workflow for existing CampusPool routes.
// Existing Rides/profile storage remains SQLite until a separate migration.
const {OtpError,normalize,COOLDOWN_SECONDS} = require('./pg-store');
const emailProvider=require('./email-provider');
const smsProvider=require('../sms-provider');
const {createVerifyProvider}=require('./twilio-verify');
const twilioVerify=createVerifyProvider();
const draftTwilioVerify=createVerifyProvider({scope:'draft'});

const paths=new Set([
  '/api/auth/login-request','/api/auth/send-email-otp',
  '/api/auth/verify-email-otp','/api/auth/send-phone-otp',
  '/api/auth/verify-phone-otp','/api/auth/register','/api/auth/registration-status'
]);
function validateText(x,max) {
  return typeof x==='string' && x.trim().length>0 && x.length<=max &&
    !/[<>\u0000-\u001f]/.test(x);
}
function waitMessage(retryAfter) {
  if(!retryAfter)return 'Try again later.';
  const minutes=Math.ceil(retryAfter/60);
  return retryAfter>=60?'Try again in '+minutes+' minute'+(minutes===1?'':'s')+'.':'Try again in '+retryAfter+' seconds.';
}
function errorPayload(error) {
  return {success:false,error:error.code,message:
    error.code==='RATE_LIMITED'||error.code==='RESEND_COOLDOWN'
      ? 'Too many requests. '+waitMessage(error.retryAfter)
      : (error.code==='DELIVERY_UNAVAILABLE'||error.code==='DELIVERY_EXPIRED')?'Verification delivery is unavailable. '+waitMessage(error.retryAfter)
      : error.code==='INVALID_OTP'?'Incorrect verification code.'
      : error.code==='VERIFICATION_REQUIRED'?'Verify both email and phone again.'
      : error.code==='OTP_LOCKED'?'Too many incorrect attempts. '+waitMessage(error.retryAfter)
      : error.code==='OTP_EXPIRED'?'Code expired. Request another code.'
      : 'Verification could not be completed.',
    ...(error.retryAfter?{retryAfter:error.retryAfter}:{})
  };
}
function resultOrError(out,sendJson) {
  if(out.ok)return false;
  const status=out.error==='OTP_LOCKED'?403:400;
  sendJson(status,{success:false,error:out.error,attemptsRemaining:out.attemptsRemaining,
    ...(out.retryAfter?{retryAfter:out.retryAfter}:{}),
    message:out.error==='OTP_LOCKED'?'Too many incorrect attempts. '+waitMessage(out.retryAfter):
      out.error==='OTP_UNAVAILABLE'?'This code could not be verified. Request another SMS and try again.':'Incorrect verification code.'});
  return true;
}

async function handlePgAuth({pathname,method,parseBody,sendJson,db,setSessionCookie,getClientIp,store,
  mailProvider=emailProvider,smsDeliveryProvider=smsProvider,phoneVerificationProvider=twilioVerify,identity=null,setPostgresCookie=null,
  registrationDrafts=null,getRegistrationResumeToken=null,draftPhoneVerificationProvider=draftTwilioVerify}) {
  if(method!=='POST'||!paths.has(pathname))return false;
  // Opt-in dependency injection only; the browser controller enforces HTTPS origin and cookie transport.
  async function draftContext(){
    if(!registrationDrafts||!identity||typeof getRegistrationResumeToken!=='function')
      throw new OtpError('REGISTRATION_UNAVAILABLE',403);
    const resumeToken=await getRegistrationResumeToken();
    if(typeof resumeToken!=='string'||!resumeToken)
      throw new OtpError('REGISTRATION_UNAVAILABLE',403);
    return {drafts:registrationDrafts,resumeToken};
  }
  let signupEmailVerification=false;
  try {
    if(pathname==='/api/auth/registration-status'){
      if(!registrationDrafts)return false;
      const registration=await draftContext();
      sendJson(200,{success:true,registration:await registrationDrafts.status(registration.resumeToken)});
      return true;
    }
    if(pathname==='/api/auth/login-request') {
      const body=await parseBody();
      if(typeof body.identifier!=='string'||body.identifier.trim().length>254) {
        throw new OtpError('INVALID_IDENTIFIER');
      }
      const identifier=body.identifier.trim().toLowerCase();
      const validIdentifier=identifier.includes('@')
        ? (()=>{try{return !!normalize('email',identifier);}catch{return false;}})()
        : /^(?:\+?91)?[6-9][0-9]{9}$/.test(identifier.replace(/[\s-]/g,''));
      if(!validIdentifier)throw new OtpError('INVALID_IDENTIFIER');
      // Check service readiness before lookup. A missing provider must not
      // reveal whether the submitted account exists.
      if(!mailProvider.configured())throw new OtpError('EMAIL_PROVIDER_NOT_CONFIGURED',503);
      await store.throttleLoginLookup({identifier,ip:getClientIp()});
      const user=identity?await identity.getProfileByIdentifier(identifier):db.getProfileByIdentifier(identifier);
      const publicResponse={
        success:true,expiresInSeconds:300,resendAfterSeconds:COOLDOWN_SECONDS,
        message:'If a verified CampusPool account exists, a code will be sent to its registered email.'
      };
      if(!user||!user.isVerified){
        sendJson(200,publicResponse);
        return true;
      }
      try {
        await store.issue({
          purpose:'login',channel:'email',target:user.email,ip:getClientIp(),
          deliver:({target,code})=>mailProvider.sendOtpEmail(target,code)
        });
      } catch(error) {
        // Provider outage, cooldown, or already-active challenges must not
        // reveal that a registered account exists. The lookup-level buckets
        // still enforce shared IP and identifier rate limiting.
        if(!(error instanceof OtpError) ||
           !['RESEND_COOLDOWN','RATE_LIMITED','OTP_LOCKED','DELIVERY_UNAVAILABLE','DELIVERY_EXPIRED'].includes(error.code)){
          throw error;
        }
        if(error.code==='DELIVERY_UNAVAILABLE'||error.code==='DELIVERY_EXPIRED'){
          // Operational signal only. Never log a user's identifier, code or key.
          console.warn(JSON.stringify({event:'otp_delivery_unavailable',channel:'email'}));
        }
      }
      sendJson(200,publicResponse);
      return true;
    }
    if(pathname==='/api/auth/send-email-otp') {
      const body=await parseBody(),email=normalize('email',body.email);
      const registration=registrationDrafts?await draftContext():null;
      if(!registration&&(!validateText(body.name,100)||typeof body.phone!=='string')) throw new OtpError('INVALID_PROFILE');
      const pending=registration?await registrationDrafts.status(registration.resumeToken):null;
      if(pending&&pending.email!==email)throw new OtpError('REGISTRATION_UNAVAILABLE',403);
      const phone=pending?pending.phone:normalize('sms',body.phone);
      const name=registration?'':body.name.trim();
      const check=identity?await identity.checkUniqueness(name,email,phone):db.checkUniqueness(name,email,phone);
      if(!check.unique) {
        sendJson(409,{success:false,error:'NOT_UNIQUE',message:'These details could not be registered.'});
        return true;
      }
      if(!mailProvider.configured())throw new OtpError('EMAIL_PROVIDER_NOT_CONFIGURED',503);
      const result=await store.issue({
        purpose:registration?'signup_draft_email':'signup_email',channel:'email',target:email,ip:getClientIp(),registration,
        deliver:({target,code})=>mailProvider.sendOtpEmail(target,code)
      });
      sendJson(200,{success:true,expiresInSeconds:result.expiresInSeconds,resendAfterSeconds:result.resendAfterSeconds,providerAccepted:true,
        message:'Verification code submitted to email provider. Check your inbox; receipt is not yet confirmed.'});
      return true;
    }
    if(pathname==='/api/auth/verify-email-otp') {
      const body=await parseBody();
      const isLoginFlow=body.isLoginFlow===true;
      const identifier=typeof body.email==='string'?body.email.trim().toLowerCase():'';
      if(registrationDrafts&&!isLoginFlow){
        const registration=await draftContext();
        const out=await store.verify({
          purpose:'signup_draft_email',channel:'email',target:normalize('email',identifier),
          code:body.otp,ip:getClientIp(),registration
        });
        if(resultOrError(out,sendJson))return true;
        sendJson(200,{success:true,isLogin:false,registration:out.registration,
          message:'Campus email verified. Registration progress saved.'});
        return true;
      }
      // A user may sign in using their verified phone, but the OTP is always
      // delivered to and verified against their registered campus email.
      const user=identity?await identity.getProfileByIdentifier(identifier):db.getProfileByIdentifier(identifier);
      if(isLoginFlow && !user) {
        throw new OtpError('INVALID_OR_EXPIRED_OTP',400);
      }
      const email=user?user.email:normalize('email',identifier);
      signupEmailVerification=!isLoginFlow&&!user;
      const out=await store.verify({
        purpose:user?'login':'signup_email',channel:'email',
        target:email,code:body.otp,ip:getClientIp()
      });
      if(!out.ok){
        if(signupEmailVerification&&out.error==='OTP_LOCKED'){resultOrError(out,sendJson);return true;}
        sendJson(400,{success:false,error:'INVALID_OR_EXPIRED_OTP',
          message:'The code is invalid or expired. If you have tried several times, wait before requesting another code.'});
        return true;
      }
      if(user) {
        if(identity){
          const session=await identity.sessionForEmail(user.email);
          if(!session||!setPostgresCookie(session))throw new OtpError('SESSION_FAILED',500);
        }else if(!setSessionCookie(user.email))throw new OtpError('SESSION_FAILED',500);
        sendJson(200,{success:true,isLogin:true,user,
          message:'Campus email verified. You are signed in.'});
      } else {
        sendJson(200,{success:true,isLogin:false,emailToken:out.proof,
          message:'Campus email verified.'});
      }
      return true;
    }
    if(pathname==='/api/auth/send-phone-otp') {
      const body=await parseBody(),phone=normalize('sms',body.phone);
      const registration=registrationDrafts?await draftContext():null;
      const purpose=registration?'signup_draft_phone':'signup_phone';
      const exists=identity?await identity.phoneExists(phone):db.getProfiles().some(x=>{
        const digits=String(x.phone||'').replace(/\D/g,'').slice(-10);
        return digits===phone;
      });
      if(exists) {
        sendJson(409,{success:false,error:'PHONE_ALREADY_REGISTERED',
          message:'This phone number is already registered.'});
        return true;
      }
      const provider=registration?draftPhoneVerificationProvider:phoneVerificationProvider;
      let issued;
      if(phoneVerificationProvider.selected()){
        if(!provider.allowed(phone))throw new OtpError('DELIVERY_UNAVAILABLE',503);
        issued=await store.issue({purpose,channel:'sms',target:phone,ip:getClientIp(),remote:provider,registration});
      }else{
        if(!smsDeliveryProvider.isConfigured())throw new OtpError('SMS_PROVIDER_NOT_CONFIGURED',503);
        issued=await store.issue({purpose,channel:'sms',target:phone,ip:getClientIp(),registration,
          deliver:({target,code})=>smsDeliveryProvider.sendOtpSms(target,code)});
      }
      sendJson(200,{success:true,expiresInSeconds:issued.expiresInSeconds,resendAfterSeconds:issued.resendAfterSeconds,
        message:'SMS code accepted by provider for delivery.'});
      return true;
    }
    if(pathname==='/api/auth/verify-phone-otp') {
      const body=await parseBody(),phone=normalize('sms',body.phone);
      const registration=registrationDrafts?await draftContext():null;
      const provider=registration?draftPhoneVerificationProvider:phoneVerificationProvider;
      const remote=phoneVerificationProvider.selected()?provider:null;
      if(remote&&!remote.allowed(phone))throw new OtpError('DELIVERY_UNAVAILABLE',503);
      const out=await store.verify({
        purpose:registration?'signup_draft_phone':'signup_phone',channel:'sms',target:phone,code:body.otp,ip:getClientIp(),remote,registration
      });
      if(resultOrError(out,sendJson))return true;
      sendJson(200,registration?
        {success:true,registration:out.registration,message:'Phone verified. Registration progress saved.'}:
        {success:true,phoneToken:out.proof,message:'Phone number verified.'});
      return true;
    }
    if(pathname==='/api/auth/register') {
      const body=await parseBody();
      if(registrationDrafts){
        const registration=await draftContext();
        const result=await registrationDrafts.finalize(registration.resumeToken,{name:body.name,dept:body.dept});
        if(!setPostgresCookie(result.token))throw new OtpError('SESSION_FAILED',500);
        sendJson(201,{success:true,user:result.user,message:'Campus account created and verified.'});
        return true;
      }
      const email=normalize('email',body.email),phone=normalize('sms',body.phone);
      if(!validateText(body.name,100)||!validateText(body.dept,100)) throw new OtpError('INVALID_PROFILE');
      const check=identity?await identity.checkUniqueness(body.name.trim(),email,phone):db.checkUniqueness(body.name.trim(),email,phone);
      if(!check.unique) {
        sendJson(409,{success:false,error:'NOT_UNIQUE',message:'An account already exists with these details.'});
        return true;
      }
      if(identity){
        const result=await identity.register({
          name:body.name,email,phone,dept:body.dept,
          emailProof:body.emailToken,phoneProof:body.phoneToken
        });
        if(!setPostgresCookie(result.token))throw new OtpError('SESSION_FAILED',500);
        sendJson(201,{success:true,user:result.user,message:'Campus account created and verified.'});
        return true;
      }
      // Compatibility only while legacy SQLite identity remains enabled.
      await store.consumeRegistration({
        email,phone,emailProof:body.emailToken,phoneProof:body.phoneToken
      });
      let profile;
      try{
        profile=db.createProfile({name:body.name.trim(),email,phone,dept:body.dept.trim()});
      }catch(_){
        sendJson(409,{success:false,error:'PROFILE_CREATION_FAILED'});
        return true;
      }
      if(!setSessionCookie(profile.email))throw new OtpError('SESSION_FAILED',500);
      sendJson(201,{success:true,user:profile,message:'Campus account created and verified.'});
      return true;
    }
    return false;
  } catch(error) {
    if(error instanceof OtpError) {
      // Do not reveal whether an identifier had a challenge, or whether it
      // has expired, already been consumed or been locked.
      if(signupEmailVerification&&error.code==='OTP_LOCKED'){sendJson(error.status,errorPayload(error));return true;}
      if(pathname==='/api/auth/verify-email-otp' &&
          ['NO_OTP_REQUESTED','OTP_ALREADY_USED','OTP_LOCKED','OTP_EXPIRED','OTP_UNAVAILABLE','INVALID_OR_EXPIRED_OTP'].includes(error.code)){
        sendJson(400,{success:false,error:'INVALID_OR_EXPIRED_OTP',
          message:'The code is invalid or expired. If you have tried several times, wait before requesting another code.'});
        return true;
      }
      sendJson(error.status,errorPayload(error));
      return true;
    }
    throw error;
  }
}
module.exports={handlePgAuth};
