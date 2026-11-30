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
const {PgOtpStore}=require('./stage1-otp/pg-store');
const {handlePgAuth}=require('./stage1-otp/auth-routes');
const {PgIdentity}=require('./stage1-otp/identity');
const {createVerifyProvider,isConfigured}=require('./stage1-otp/twilio-verify');
const {checkRuntime}=require('./scripts/check-runtime-config');
scoped.mock.restore();

const PHONE='6000000000', OTHER='6000000001', EMAIL='fixture@students.mituniversity.edu.in';
const ACCOUNT='AC'+'a'.repeat(32), SERVICE='VA'+'b'.repeat(32), SID='VE'+'c'.repeat(32);
const env={SMS_PROVIDER:'twilio_verify',APP_ENV:'staging',AUTH_OTP_BACKEND:'postgres',
  TWILIO_VERIFY_ACCOUNT_SID:ACCOUNT,TWILIO_VERIFY_AUTH_TOKEN:'d'.repeat(32),
  TWILIO_VERIFY_SERVICE_SID:SERVICE,TWILIO_VERIFY_TRIAL_PHONE:PHONE};
const payload=x=>({sid:SID,service_sid:SERVICE,account_sid:ACCOUNT,to:'+91'+PHONE,channel:'sms',
  status:'pending',date_created:new Date(Date.now()-1000).toISOString(),...x});
const reply=(p,status=200)=>({ok:status>=200&&status<300,status,json:async()=>p});

function providerFixture() {
  const calls=[];
  let createdAt=Date.now()-1000, sid=SID, startResponse=null, checkResponse=()=>reply(payload({sid,status:'approved'}));
  const remote=createVerifyProvider({env,fetchImpl:async (url,opts)=>{
    calls.push({url,opts});
    if(url.endsWith('/Verifications'))return startResponse?startResponse():reply(payload({sid,date_created:new Date(createdAt).toISOString()}));
    return checkResponse();
  }});
  return {remote,calls,setCheck:f=>checkResponse=f,setCreatedAt:t=>createdAt=t,setSid:v=>sid=v,setStart:f=>startResponse=f};
}

function repoFixture(provider) {
  let row=null;let locked=false;let generation=0; let session=false; let emailHash=null;const rates=[]; const guesses=new Map();
  const query=async(sql,args=[])=>{
    const res=(rows=[])=>({rows,rowCount:rows.length});
    if(sql.startsWith('SELECT expires_at FROM otp_rate_buckets')){
      const g=guesses.get(args[0]);return res(g&&g.attempts>=args[1]&&g.expires_at>Date.now()?[g]:[]);
    }
    if(sql.startsWith('DELETE FROM otp_rate_buckets')){guesses.delete(args[0]);return res();}
    if(sql.startsWith('INSERT INTO otp_rate_buckets')){
      rates.push(args[0]);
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
      row.state=args[7]?'locked':row.expires_at>Date.now()?'active':'failed';
      return res([{...row}]);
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
    if(sql.startsWith("UPDATE otp_challenges SET state='failed'")){row.state='failed';return res();}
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
  store.tx=async fn=>{assert.equal(locked,false);locked=true;try{return await fn({query});}finally{locked=false;}};
  const identity=new PgIdentity(store);
  async function act(path,body){
    let status,data;
    await handlePgAuth({pathname:'/api/auth/'+path,method:'POST',parseBody:async()=>body,
      sendJson:(s,b)=>{status=s;data=b;},getClientIp:()=>'203.0.113.1',store,identity,
      phoneVerificationProvider:provider.remote,setPostgresCookie:()=>{session=true;return true;}});
    return {status,data};
  }
  return {act,rates,expireGuesses:()=>{for(const g of guesses.values())g.expires_at=new Date(0);},release:()=>{row.resend_at=new Date(0);},row:()=>row,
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
