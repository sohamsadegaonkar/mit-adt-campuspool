'use strict';
// Test-only preload for the real server. Never imported by application code.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const db=new URL(process.env.OTP_DATABASE_URL||'http://invalid');
if(process.env.QA_DISPOSABLE_REGISTRATION!=='YES'||db.hostname!=='127.0.0.1'||
   db.pathname!=='/campuspool_registration_browser_test'||
   process.env.REGISTRATION_ORIGIN!=='https://127.0.0.1:4199'||
   !process.env.REGISTRATION_FIXTURE_DIR)
  throw Error('Refusing non-disposable registration test fixture');
const dir=process.env.REGISTRATION_FIXTURE_DIR;
// This preview-only experiment changes the *short sign-in lookup* bucket,
// not code creation, delivery, verification, or any normal server default.
// The validated QA launcher supplies both markers for its disposable child.
if(process.env.QA_SYNTHETIC_MOBILITY_TEST==='YES'&&process.env.CP_QA_EGRESS_ROLE==='fixture'){
  if(process.env.EMAIL_PROVIDER!=='disabled'||process.env.SMS_PROVIDER!=='disabled')
    throw Error('QA sign-in burst requires disabled real delivery');
  const {PgOtpStore}=require('../stage1-otp/pg-store');
  const enforce=PgOtpStore.prototype.rate;
  PgOtpStore.prototype.rate=function(client,label,key,limit,seconds){
    if(label==='login-lookup-cooldown'&&limit===1&&seconds===60){
      return enforce.call(this,client,label,key,3,5);
    }
    return enforce.call(this,client,label,key,limit,seconds);
  };
}
// Keep the real application listener private even outside a CI network namespace.
const net=require('node:net');
const listen=net.Server.prototype.listen;
net.Server.prototype.listen=function(port,host,...args){
  if(Number(port)===4198&&host==='0.0.0.0')return listen.call(this,port,'127.0.0.1',...args);
  throw Error('Unexpected listener in the registration test process');
};

function deliver(channel,target,code){
  if(channel==='sms'&&fs.existsSync(path.join(dir,'sms-down')))return {accepted:false};
  const filename=crypto.createHash('sha256').update(channel+':'+target).digest('hex');
  fs.writeFileSync(path.join(dir,filename),code,{mode:0o600});
  return {accepted:true};
}
const mail=require('../stage1-otp/email-provider');
mail.configured=()=>true;
mail.sendOtpEmail=async(target,code)=>deliver('email',target,code);
const sms=require('../sms-provider');
sms.isConfigured=()=>true;
sms.sendOtpSms=async(target,code)=>deliver('sms',target,code);
