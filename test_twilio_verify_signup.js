'use strict';
const assert=require('node:assert/strict');
const {test,mock}=require('node:test');
const Module=require('node:module');
// The in-memory transaction fixture does not open a network or PostgreSQL connection.
const load=Module._load;
const scoped=mock.method(Module,'_load',function(id,...rest){
  if(id==='pg')return {Pool:class {constructor(){throw Error('No real PG pool in this test');}}};
  return load.call(this,id,...rest);
});
const {PgOtpStore,OtpError}=require('./stage1-otp/pg-store');
const {handlePgAuth}=require('./stage1-otp/auth-routes');
const {PgIdentity}=require('./stage1-otp/identity');
const {createRegistrationHttp}=require('./stage1-otp/registration-http');
const {createVerifyProvider,isConfigured}=require('./stage1-otp/twilio-verify');
const {checkRuntime}=require('./scripts/check-runtime-config');
scoped.mock.restore();

const PHONE='6000000000', OTHER='6000000001', EMAIL='fixture@students.mituniversity.edu.in';
const ACCOUNT='AC'+'a'.repeat(32), SERVICE='VA'+'b'.repeat(32), SID='VE'+'c'.repeat(32);
const DRAFT_SERVICE='VA'+'e'.repeat(32), RECOVERY_SERVICE='VA'+'f'.repeat(32);
const env={SMS_PROVIDER:'twilio_verify',APP_ENV:'staging',AUTH_OTP_BACKEND:'postgres',
  TWILIO_VERIFY_ACCOUNT_SID:ACCOUNT,TWILIO_VERIFY_AUTH_TOKEN:'d'.repeat(32),
  TWILIO_VERIFY_SERVICE_SID:SERVICE,TWILIO_VERIFY_TRIAL_PHONE:PHONE,
  TWILIO_VERIFY_DRAFT_SERVICE_SID:DRAFT_SERVICE,TWILIO_VERIFY_RECOVERY_SERVICE_SID:RECOVERY_SERVICE};
const payload=x=>({sid:SID,service_sid:SERVICE,account_sid:ACCOUNT,to:'+91'+PHONE,channel:'sms',
  status:'pending',date_created:new Date(Date.now()-1000).toISOString(),...x});
const reply=(p,status=200)=>({ok:status>=200&&status<300,status,json:async()=>p});

function providerFixture(overrides={}) {
  const calls=[];
  let createdAt=Date.now()-1000, sid=SID, startResponse=null, checkResponse=null;
  const config={...env,...overrides};
  const fetchImpl=async (url,opts)=>{
    const [serviceSid,operation]=url.split('/').slice(-2);
    calls.push({url,opts,serviceSid,operation});
    const response=payload({sid,service_sid:serviceSid,date_created:new Date(createdAt).toISOString()});
    if(operation==='Verifications')return startResponse?startResponse(serviceSid):reply(response);
    return checkResponse?checkResponse(serviceSid):reply({...response,status:'approved'});
  };
  const remote=createVerifyProvider({env:config,fetchImpl});
  const draft=createVerifyProvider({env:config,fetchImpl,scope:'draft'});
  const recovery=createVerifyProvider({env:config,fetchImpl,scope:'recovery'});
  return {remote,draft,recovery,calls,setCheck:f=>checkResponse=f,setCreatedAt:t=>createdAt=t,setSid:v=>sid=v,setStart:f=>startResponse=f};
}

function repoFixture(provider) {
  let row=null;let locked=false;let generation=0; let session=false; let emailHash=null;const cooldownKeys=[]; const guesses=new Map(),cooldowns=new Map();
  let revision='1',draftBinding=null,phoneVerified=false,eligible='draft-1';
  const resume='a'.repeat(43),rotated='b'.repeat(43);
  const state=()=>({email:EMAIL,phone:PHONE,emailVerified:false,phoneVerified,expiresAt:new Date(Date.now()+300000)});
  const events=[];
  const drafts={
    async status(value){if(value!==resume&&value!==rotated)throw new OtpError('REGISTRATION_UNAVAILABLE',403);return state();},
    async assertCanIssue(_client,{target}){assert.equal(locked,true);assert.equal(target,PHONE);events.push('prepare-draft');return {row_revision:revision};},
    async bindIssuedChallenge(_client,{challengeId,expectedRevision}){
      assert.equal(locked,true);assert.equal(row.state,'pending');
      if(expectedRevision!==revision)throw new OtpError('REGISTRATION_UNAVAILABLE',403);
      assert.equal(row.id,challengeId);draftBinding=challengeId;events.push('bind-draft');
    },
    async assertBoundChallenge(_client,{challengeId}){
      assert.equal(locked,true);
      if(draftBinding!==challengeId)throw new OtpError('REGISTRATION_UNAVAILABLE',403);
      events.push('check-draft');
    },
    async recordVerifiedChallenge(client,details){
      await this.assertBoundChallenge(client,details);phoneVerified=true;row.consumed=true;events.push('record-draft');return state();
    },
    async recoveryCandidate(){assert.equal(locked,true);return eligible;},
    async recoverVerifiedContact(_client,{expectedDraftId}){
      assert.equal(locked,true);events.push('recover:'+expectedDraftId);
      if(expectedDraftId!==eligible||!eligible)return null;
      return {resumeToken:rotated,state:state()};
    }
  };
  const query=async(sql,args=[])=>{
    const res=(rows=[])=>({rows,rowCount:rows.length});
    if(sql.startsWith('SELECT expires_at FROM otp_rate_buckets')){
      if(args.length===1){
        const c=cooldowns.get(args[0]);return res(c?[c]:[]);
      }
      const g=guesses.get(args[0]);return res(g&&g.attempts>=args[1]&&g.expires_at>Date.now()?[g]:[]);
    }
    if(sql.startsWith('DELETE FROM otp_rate_buckets')){guesses.delete(args[0]);return res();}
    if(sql.startsWith('INSERT INTO otp_rate_buckets')){
      if(sql.includes('clock_timestamp()')){
        cooldownKeys.push(args[0]);
        if(cooldowns.get(args[0])?.expires_at>Date.now())return res();
        const next={expires_at:new Date(Date.now()+args[1]*1000)};
        cooldowns.set(args[0],next);
        return res([next]);
      }
      if(!sql.includes('WHERE otp_rate_buckets.expires_at'))return res([{attempts:1}]);
      const prev=guesses.get(args[0]);const inWindow=prev&&prev.expires_at>Date.now();
      if(inWindow&&prev.attempts>=args[2])return res();
      const attempts=inWindow?prev.attempts+1:1;
      const g={attempts,expires_at:!inWindow||attempts>=args[2]?new Date(Date.now()+args[1]*1000):prev.expires_at};
      guesses.set(args[0],g);return res([g]);
    }
    if(sql.startsWith('SELECT id,code_hmac'))return res(row&&row.target_hash===args[2]?[{...row}]:[]);
    if(sql.startsWith('INSERT INTO otp_challenges')){
      if(row?.resend_at>Date.now()||row?.state==='pending'&&row.leaseAt>Date.now()-12000)return res();
      if(!row)row={id:args[0],target_hash:args[3],code_hmac:args[4],attempt_count:0,expires_at:new Date()};
      row.state=row.state==='locked'?'locked':'pending';row.leaseAt=Date.now();row.generation=String(++generation);row.resend_at=new Date(Date.now()+1000*args[5]);
      return res([{...row}]);
    }
    if(sql.startsWith('UPDATE otp_challenges SET id=$3')){
      if(!row||row.id!==args[0]||row.generation!==args[1]||!['pending','locked'].includes(row.state))return res();
      row.id=args[2];row.code_hmac=args[3];row.attempt_count=args[4];
      row.expires_at=args[5]?new Date(Math.min(row.expires_at,args[6])):args[6];
      row.state=args[7]?'locked':row.expires_at>Date.now()?(args[8]?'pending':'active'):'failed';
      return res([{...row}]);
    }
    if(sql.startsWith("UPDATE otp_challenges SET state='active'")){
      if(row.state!=='pending'||row.id!==args[0]||row.expires_at<=Date.now())return res();
      row.state='active';events.push('activate');return res([{...row}]);
    }
    if(sql.includes("state='pending',attempt_count=$2")){
      row.state='pending';row.attempt_count=args[1];row.leaseAt=Date.now();row.generation=String(++generation);return res([{...row}]);
    }
    if(sql.startsWith('SELECT id FROM otp_challenges WHERE id='))return res(
      row?.id===args[0]&&row.state==='pending'&&row.code_hmac===args[1]&&row.generation===args[2]&&row.expires_at>Date.now()?[row]:[]);
    if(sql.startsWith('UPDATE otp_challenges SET state=$3')&&row?.id===args[0]&&row.generation===args[1]){
      row.state=args[2];return res();
    }
    if(sql.startsWith("UPDATE otp_challenges SET state='verified'")){
      row.state='verified';row.proof_hash=args[1];return res();
    }
    if(sql.startsWith('UPDATE otp_challenges SET state=$2')){row.state=args[1];return res();}
    if(sql.startsWith("UPDATE otp_challenges SET state='failed'")){
      row.state='failed';
      if(args[2])row.code_hmac=args[2];
      return res();
    }
    if(sql.startsWith('SELECT 1 FROM campus_users'))return res();
    if(sql.includes("purpose='signup_email'")&&sql.includes("purpose='signup_phone'"))return res([
      ...(emailHash===args[1]?[{id:'email'}]:[]),
      ...(row?.state==='verified'&&row.proof_hash===args[3]&&!row.consumed?[{id:row.id}]:[])
    ]);
    if(sql.startsWith('INSERT INTO campus_users'))return res([{id:'fixture-id',name:args[0],email:args[1],phone:args[2],dept:args[3],is_verified:true}]);
    if(sql.startsWith('UPDATE otp_challenges SET proof_consumed_at')){row.consumed=true;return res();}
    if(sql.startsWith('INSERT INTO campus_sessions')||sql.startsWith('INSERT INTO campus_identity_audit'))return res();
    throw Error('Unexpected fixture query');
  };
  const pool={query};
  const store=new PgOtpStore({pool,hmacKey:'fixture'.repeat(8)});
  store.tx=async fn=>{
    assert.equal(locked,false);locked=true;
    const snapshot=row&&{...row},oldGuesses=new Map(guesses),oldCooldowns=new Map(cooldowns);
    try{return await fn({query});}
    catch(error){
      row=snapshot;
      guesses.clear();for(const [key,val] of oldGuesses)guesses.set(key,val);
      cooldowns.clear();for(const [key,val] of oldCooldowns)cooldowns.set(key,val);
      throw error;
    }
    finally{locked=false;}
  };
  const identity=new PgIdentity(store);
  async function act(path,body,{draft=false}={}){
    let status,data;
    await handlePgAuth({pathname:'/api/auth/'+path,method:'POST',parseBody:async()=>body,
      sendJson:(s,b)=>{status=s;data=b;},getClientIp:()=>'203.0.113.1',store,identity,
      phoneVerificationProvider:provider.remote,draftPhoneVerificationProvider:provider.draft,
      smsDeliveryProvider:{isConfigured:()=>{throw Error('Unexpected legacy SMS fallback');}},
      setPostgresCookie:()=>{session=true;return true;},
      ...(draft?{registrationDrafts:drafts,getRegistrationResumeToken:()=>resume}:{})});
    return {status,data};
  }
  const origin='https://fixture.example.invalid';
  const controller=createRegistrationHttp({drafts,store,identity,origin,phoneVerificationProvider:provider.remote,
    draftPhoneVerificationProvider:provider.draft,recoveryPhoneVerificationProvider:provider.recovery,smsDeliveryProvider:{isConfigured:()=>{throw Error('Unexpected legacy SMS fallback');}}});
  async function http(path,body,{draft=false}={}){
    let status,data;const headers=new Map();
    const handled=await controller({pathname:'/api/auth/'+path,method:'POST',req:{headers:{origin,
      'x-registration-request':'1','content-type':'application/json',
      ...(draft?{cookie:'__Host-cp_registration='+resume}:{})}},res:{
      getHeader:key=>headers.get(key),setHeader:(key,val)=>headers.set(key,val)},
      parseBody:async()=>body,sendJson:(s,b)=>{status=s;data=b;},getClientIp:()=>'203.0.113.2'});
    assert.equal(handled,true);return {status,data,cookie:headers.get('Set-Cookie')};
  }
  return {act,http,events,cooldownKeys,revoke:()=>{eligible=null;},
    chooseOther:()=>{eligible='draft-2';},
    changeDraft:()=>{revision=String(Number(revision)+1);draftBinding=null;},
    expireGuesses:()=>{for(const g of guesses.values())g.expires_at=new Date(0);},release:()=>{row.resend_at=new Date(0);cooldowns.clear();},row:()=>row,
    setEmailProof:proof=>emailHash=require('node:crypto').createHash('sha256').update(proof).digest('hex'),
    session:()=>session,locked:()=>locked};
}
const send=(f,phone=PHONE)=>f.act('send-phone-otp',{phone});
const verify=(f,otp='123456')=>f.act('verify-phone-otp',{phone:PHONE,otp});

test('Twilio staging trial is opt-in, one approved handset, no fallback',async()=>{
  assert.equal(isConfigured(env),true);
  assert.equal(isConfigured({...env,APP_ENV:'production'}),false);
  assert.equal(isConfigured({...env,AUTH_OTP_BACKEND:'sqlite'}),false);
  assert.equal(isConfigured({...env,TWILIO_VERIFY_AUTH_TOKEN:''}),false);
  const getSms=(target,e)=>checkRuntime({target,env:e}).checks.find(x=>x.code.startsWith('SMS_')).ok;
  assert.equal(getSms('staging',env),true);
  assert.equal(getSms('production',{...env,APP_ENV:'production'}),false);
  const p=providerFixture(),f=repoFixture(p);
  const out=await send(f,OTHER);
  assert.equal(out.status,503);assert.equal(p.calls.length,0);
});
test('route send + bound provider approval issues a single proof; both proofs still needed for a session',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  assert.equal((await send(f)).status,200);
  assert.equal((await send(f)).status,429);
  assert.equal(p.calls[0].opts.body.get('Channel'),'sms');
  assert.equal(p.calls[0].opts.body.has('CustomCode'),false);
  assert.equal(p.calls[0].opts.redirect,'error');
  p.setCheck(()=>{assert.equal(f.locked(),false);return reply(payload({status:'approved'}));});
  const approved=await verify(f);
  assert.equal(approved.status,200);
  assert.match(approved.data.phoneToken,/^[\w-]{43}$/);
  assert.equal(p.calls[1].opts.body.get('VerificationSid'),SID);
  assert.equal(f.session(),false);
  assert.equal((await verify(f)).data.error,'OTP_ALREADY_USED');
  assert.equal(p.calls.length,2);
  const reg={phone:PHONE,email:EMAIL,name:'Synthetic Student',dept:'Fixture',
    phoneToken:approved.data.phoneToken,emailToken:'e'.repeat(43)};
  assert.equal((await f.act('register',reg)).status,403);assert.equal(f.session(),false);
  f.setEmailProof(reg.emailToken);
  assert.equal((await f.act('register',reg)).status,201);assert.equal(f.session(),true);
  assert.equal((await f.act('register',reg)).status,403);
});
test('same SID on resend keeps the original deadline and attempt count',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  p.setCheck(()=>reply(payload()));
  assert.equal((await send(f)).status,200);
  await verify(f);
  const expiry=+f.row().expires_at;
  f.release();
  assert.equal((await send(f)).status,200);
  assert.equal(f.row().attempt_count,1);
  assert.equal(+f.row().expires_at,expiry);
  p.setCreatedAt(Date.now()-301000); f.release();
  assert.equal((await send(f)).data.error,'DELIVERY_EXPIRED');
});
test('a timeout or ambiguous 404 never issues proof and does not recheck automatically',async()=>{
  for(const response of [()=>reply(null,404),()=>{throw Error('timeout');},
    ()=>reply(payload({status:'approved',sid:'VE'+'f'.repeat(32)}))]){
    const p=providerFixture(),f=repoFixture(p);
    await send(f);p.setCheck(response);
    const out=await verify(f); assert.equal(out.status,400);
    assert.equal(out.data.phoneToken,undefined);
    assert.equal(out.data.error,'OTP_UNAVAILABLE');
    await verify(f); assert.equal(p.calls.length,2);assert.equal(f.session(),false);
  }
});
test('another check cannot run while an exact attempt is in flight',async()=>{
  const p=providerFixture(),f=repoFixture(p);await send(f);
  let entered,release;
  const providerEntered=new Promise(r=>{entered=r;});
  p.setCheck(()=>new Promise(r=>{release=r;entered();}));
  const pending=verify(f); await providerEntered;
  assert.equal((await verify(f)).data.error,'OTP_UNAVAILABLE');
  release(reply(payload({status:'approved'})));
  assert.equal((await pending).status,200);
  assert.equal(p.calls.length,2);
});
test('wrong provider code is counted and the sixth attempt locks',async()=>{
  const p=providerFixture(),f=repoFixture(p);await send(f);
  p.setCheck(()=>reply(payload()));
  for(let i=0;i<5;i++)assert.equal((await verify(f)).data.error,'INVALID_OTP');
  const lock=await verify(f); assert.equal(lock.status,403);assert.ok(lock.data.retryAfter>=599);
  assert.equal((await verify(f)).status,403);
  assert.equal(p.calls.length,7);
});


test('uncertain resend preserves the binding and attempts, and disables verification until confirmed',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  await send(f); p.setCheck(()=>reply(payload()));
  await verify(f);
  const prior={...f.row()};
  f.release(); p.setStart(()=>{throw Error('response lost');});
  assert.equal((await send(f)).data.error,'DELIVERY_UNAVAILABLE');
  assert.equal(f.row().state,'failed');
  assert.equal(f.row().code_hmac,prior.code_hmac);
  assert.equal(f.row().attempt_count,1);
  assert.equal(+f.row().expires_at,+prior.expires_at);
  assert.equal((await verify(f)).data.error,'OTP_UNAVAILABLE');
  assert.equal(p.calls.length,3);
  assert.equal((await send(f)).status,429);
  f.release(); p.setStart(null);
  assert.equal((await send(f)).status,200);
  assert.equal(f.row().attempt_count,1);
  assert.equal(f.row().code_hmac,prior.code_hmac);
});

test('locked binding persists through uncertain and confirmed same-SID sends; only different SID resets',async()=>{
  const p=providerFixture(),f=repoFixture(p);await send(f);
  p.setCheck(()=>reply(payload()));
  for(let i=0;i<6;i++)await verify(f);
  const prior={...f.row()};
  f.release();assert.equal((await send(f)).status,403);assert.equal(p.calls.length,7);
  f.expireGuesses();p.setStart(()=>{throw Error('response lost');});
  assert.equal((await send(f)).status,503);
  assert.equal(f.row().state,'locked');
  assert.equal(f.row().code_hmac,prior.code_hmac);
  assert.equal(f.row().attempt_count,5);
  f.release();p.setStart(null);
  const locked=await send(f);
  assert.equal(locked.status,403);
  assert.equal(locked.data.success,false);
  assert.equal(locked.data.error,'OTP_LOCKED');
  assert.equal(f.row().attempt_count,5);
  f.release();p.setSid('VE'+'e'.repeat(32));
  assert.equal((await send(f)).status,200);
  assert.equal(f.row().attempt_count,0);
  assert.notEqual(f.row().code_hmac,prior.code_hmac);
});


test('a different confirmed SID does not reset the shared six-attempt budget',async()=>{
  const p=providerFixture(),f=repoFixture(p);await send(f);
  p.setCheck(()=>reply(payload()));
  for(let i=0;i<4;i++)assert.equal((await verify(f)).data.error,'INVALID_OTP');
  f.release();
  const newer='VE'+'e'.repeat(32);p.setSid(newer);p.setCheck(()=>reply(payload({sid:newer})));
  assert.equal((await send(f)).status,200);
  assert.equal((await verify(f)).data.attemptsRemaining,1);
  assert.equal((await verify(f)).status,403);
  assert.equal((await send(f)).status,403);
});

test('draft phone binds definitive challenge before activation and returns saved state, not a token',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  assert.equal((await f.act('send-phone-otp',{phone:PHONE},{draft:true})).status,200);
  assert.deepEqual(f.events,['prepare-draft','bind-draft','activate']);
  const approved=await f.act('verify-phone-otp',{phone:PHONE,otp:'123456'},{draft:true});
  assert.equal(approved.status,200);
  assert.equal(approved.data.registration.phoneVerified,true);
  assert.equal(approved.data.registration.emailVerified,false);
  assert.equal(Object.hasOwn(approved.data,'phoneToken'),false);
  assert.equal(f.session(),false);
  assert.equal(f.row().consumed,true);
});
test('draft edit during provider send prevents late activation; no provider I/O under a transaction',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  p.setStart(service_sid=>{assert.equal(f.locked(),false);f.changeDraft();return reply(payload({service_sid}));});
  const result=await f.act('send-phone-otp',{phone:PHONE},{draft:true});
  assert.equal(result.status,403);
  assert.notEqual(f.row().state,'active');
  assert.equal((await f.act('verify-phone-otp',{phone:PHONE,otp:'123456'},{draft:true})).status,400);
  assert.equal(p.calls.length,1);
});
test('draft edit after a provider check starts prevents recording proof',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  await f.act('send-phone-otp',{phone:PHONE},{draft:true});
  p.setCheck(service_sid=>{assert.equal(f.locked(),false);f.changeDraft();return reply(payload({status:'approved',service_sid}));});
  assert.equal((await f.act('verify-phone-otp',{phone:PHONE,otp:'123456'},{draft:true})).status,403);
  assert.equal(f.events.includes('record-draft'),false);
  assert.equal(f.row().state,'pending');
  assert.equal(f.session(),false);
});
test('fresh phone recovery sends only for an eligible draft and rotates the cookie, not the session',async()=>{
  const p=providerFixture(),f=repoFixture(p),g=repoFixture(p);
  const request={channel:'sms',target:PHONE};
  g.revoke();
  const hidden=await g.http('registration-recovery-request',request);
  assert.equal(hidden.status,200);
  assert.equal(p.calls.length,0);
  assert.equal((await g.http('registration-recovery-verify',{...request,otp:'123456'})).status,403);
  assert.equal(p.calls.length,0);
  const eligible=await f.http('registration-recovery-request',request);
  assert.deepEqual(eligible,hidden);
  assert.equal(p.calls.length,1);
  const restored=await f.http('registration-recovery-verify',{...request,otp:'123456'});
  assert.equal(restored.status,200);
  assert.ok(restored.data.registration);
  assert.equal(Object.hasOwn(restored.data,'resumeToken'),false);
  assert.match(restored.cookie,/^__Host-cp_registration=b+; Path=\/; HttpOnly; Secure; SameSite=Strict;/);
  assert.equal(f.row().consumed,true);
  assert.equal(f.session(),false);
});
test('recovery challenge cannot be redirected to a different draft before or during provider approval',async()=>{
  const p=providerFixture(),f=repoFixture(p),g=repoFixture(p);
  const request={channel:'sms',target:PHONE};
  await f.http('registration-recovery-request',request);
  f.chooseOther();
  assert.equal((await f.http('registration-recovery-verify',{...request,otp:'123456'})).status,403);
  assert.equal(p.calls.length,1);
  await g.http('registration-recovery-request',request);
  p.setCheck(service_sid=>{assert.equal(g.locked(),false);g.chooseOther();return reply(payload({status:'approved',service_sid}));});
  const revoked=await g.http('registration-recovery-verify',{...request,otp:'123456'});
  assert.equal(revoked.status,403);
  assert.equal(revoked.cookie,undefined);
  assert.equal(g.row().consumed,undefined);
  assert.equal(g.session(),false);
});


test('ordinary, saved-draft and fresh recovery route starts and checks to separate configured scopes',async()=>{
  const p=providerFixture(),ordinary=repoFixture(p),draft=repoFixture(p),recovery=repoFixture(p);
  const phone={phone:PHONE},recover={channel:'sms',target:PHONE};
  assert.equal((await send(ordinary)).status,200);
  assert.equal(typeof (await verify(ordinary)).data.phoneToken,'string');
  assert.equal((await draft.http('send-phone-otp',phone,{draft:true})).status,200);
  const saved=await draft.http('verify-phone-otp',{...phone,otp:'123456'},{draft:true});
  assert.equal(saved.status,200);
  assert.equal(saved.data.registration.phoneVerified,true);
  assert.equal((await recovery.http('registration-recovery-request',recover)).status,200);
  assert.equal((await recovery.http('registration-recovery-verify',{...recover,otp:'123456'})).status,200);
  assert.deepEqual(p.calls.map(({serviceSid,operation})=>[serviceSid,operation]),
    [SERVICE,DRAFT_SERVICE,RECOVERY_SERVICE].flatMap(service=>[
      [service,'Verifications'],[service,'VerificationCheck']]));
});

test('missing, malformed or overlapping scope configuration disables both draft phone paths only',async()=>{
  const draftKey='TWILIO_VERIFY_DRAFT_SERVICE_SID',recoveryKey='TWILIO_VERIFY_RECOVERY_SERVICE_SID';
  const invalid=[{[draftKey]:undefined},{[recoveryKey]:undefined},{[draftKey]:'not-a-service'},
    {[recoveryKey]:'VA'+'f'.repeat(31)},{[draftKey]:SERVICE.toUpperCase()},
    {[recoveryKey]:SERVICE},{[recoveryKey]:DRAFT_SERVICE.toUpperCase()}];
  for(const overrides of invalid){
    const p=providerFixture(overrides),ordinary=repoFixture(p),draft=repoFixture(p);
    const phone={phone:PHONE},recover={channel:'sms',target:PHONE};
    assert.equal(p.remote.configured(),true);
    assert.equal(p.draft.configured(),false);
    assert.equal(p.recovery.configured(),false);
    assert.equal((await draft.http('send-phone-otp',phone,{draft:true})).status,503);
    assert.equal((await draft.http('verify-phone-otp',{...phone,otp:'123456'},{draft:true})).status,503);
    assert.equal((await draft.http('registration-recovery-request',recover)).status,503);
    assert.equal((await draft.http('registration-recovery-verify',{...recover,otp:'123456'})).status,403);
    assert.equal(p.calls.length,0);
    assert.equal((await send(ordinary)).status,200);
    assert.equal((await verify(ordinary)).status,200);
    assert.deepEqual(p.calls.map(x=>x.serviceSid),[SERVICE,SERVICE]);
  }
});

test('separate provider scopes share the authoritative contact cooldown',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  assert.equal((await send(f)).status,200);
  assert.equal((await f.http('send-phone-otp',{phone:PHONE},{draft:true})).status,429);
  const recover=await f.http('registration-recovery-request',{channel:'sms',target:PHONE});
  assert.equal(recover.status,200); // Opaque response; no second SMS.
  assert.deepEqual(p.calls.map(x=>x.serviceSid),[SERVICE]);
  assert.equal(f.cooldownKeys.length,3);
  assert.equal(new Set(f.cooldownKeys).size,1);
});

test('a provider response must identify the requested service scope',async()=>{
  const p=providerFixture(),f=repoFixture(p);
  assert.equal((await f.http('send-phone-otp',{phone:PHONE},{draft:true})).status,200);
  p.setCheck(()=>reply(payload({service_sid:SERVICE,status:'approved'})));
  const out=await f.http('verify-phone-otp',{phone:PHONE,otp:'123456'},{draft:true});
  assert.equal(out.status,400);
  assert.equal(f.events.includes('record-draft'),false);
  assert.deepEqual(p.calls.map(x=>x.serviceSid),[DRAFT_SERVICE,DRAFT_SERVICE]);
});

test('when Twilio is not selected, draft and recovery still use the explicitly selected SMS adapter',async()=>{
  const p=providerFixture({SMS_PROVIDER:'msg91',TWILIO_VERIFY_DRAFT_SERVICE_SID:undefined});
  const calls=[];
  const state={email:EMAIL,phone:PHONE,emailVerified:false,phoneVerified:true,
    expiresAt:new Date(Date.now()+300000)};
  const drafts={status:async()=>state};
  const store={rate:async()=>{},tx:async fn=>fn({}),async issue({purpose,remote,deliver}){
    assert.ok(!remote);calls.push(purpose);
    await deliver({target:PHONE,code:'123456'});
    return {expiresInSeconds:300,resendAfterSeconds:60};
  }};
  const origin='https://fixture.example.invalid';
  const http=createRegistrationHttp({drafts,store,identity:{phoneExists:async()=>false},origin,
    phoneVerificationProvider:p.remote,draftPhoneVerificationProvider:p.draft,
    recoveryPhoneVerificationProvider:p.recovery,smsDeliveryProvider:{
      isConfigured:()=>true,sendOtpSms:async()=>({accepted:true})}});
  const call=async(route,body,cookie)=>{
    let status;
    const handled=await http({pathname:'/api/auth/'+route,method:'POST',req:{headers:{
      origin,cookie,'x-registration-request':'1','content-type':'application/json'}},
      res:{},parseBody:async()=>body,sendJson:code=>{status=code;},getClientIp:()=>'203.0.113.1'});
    assert.equal(handled,true);return status;
  };
  assert.equal(await call('send-phone-otp',{phone:PHONE},'__Host-cp_registration='+'a'.repeat(43)),200);
  assert.equal(await call('registration-recovery-request',{channel:'sms',target:PHONE}),200);
  assert.deepEqual(calls,['signup_draft_phone','signup_recovery_phone']);
  assert.equal(p.calls.length,0);
});
