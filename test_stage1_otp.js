'use strict';
// Requires isolated PostgreSQL test DB: OTP_DATABASE_URL. Never points to Render production.
const { test }=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {migrate}=require('./stage1-otp/migrate');
const {PgOtpStore,OtpError}=require('./stage1-otp/pg-store');
const {sendOtpEmail,configured}=require('./stage1-otp/email-provider');

const connectionString=process.env.OTP_DATABASE_URL;
const hmacKey='stage1-test-key-'+crypto.randomBytes(32).toString('hex');
const ready=connectionString?migrate({connectionString,ssl:false}):Promise.resolve();
const stores=[];

async function makeStore() {
  await ready;
  const store=new PgOtpStore({connectionString,hmacKey,ssl:false});
  await store.ready();
  stores.push(store);
  return store;
}
async function expireSendCooldown(store,hash) {
  await store.pool.query('UPDATE otp_challenges SET resend_at=now() WHERE target_hash=$1',[hash]);
  await store.pool.query('UPDATE otp_rate_buckets SET expires_at=now() WHERE bucket_key=$1',
    [store.digest('rate:otp-send-cooldown',hash)]);
}
const hasSendWait=error=>error.retryAfter>0&&error.retryAfter<=60;
const isCooldown=error=>error.code==='RESEND_COOLDOWN'&&error.status===429&&hasSendWait(error);
const isDeliveryWait=error=>error.code==='DELIVERY_UNAVAILABLE'&&error.status===503&&hasSendWait(error);
function unique(prefix) {
  return prefix+'-'+crypto.randomBytes(8).toString('hex')+'@students.mituniversity.edu.in';
}
function capture() {
  const sent=[];
  return {sent,deliver:async payload=>{sent.push(payload);return {accepted:true,provider:'fake'};}};
}
test('Stage 1 PostgreSQL OTP lifecycle', {skip:!connectionString?'OTP_DATABASE_URL test database required':false}, async t=>{
  const store=await makeStore();
  await t.test('only HMACs stored; verified proof is one-time',async()=>{
    const target=unique('happy'), d=capture();
    const issued=await store.issue({purpose:'signup_email',channel:'email',target,ip:'203.0.113.11',deliver:d.deliver});
    assert.equal(issued.expiresInSeconds,300);
    assert.equal(issued.resendAfterSeconds,60);
    assert.equal(d.sent.length,1);
    assert.match(d.sent[0].code,/^[0-9]{6}$/);
    assert.equal(issued.code,undefined);
    const db=await store.pool.query('SELECT * FROM otp_challenges WHERE target_hash=$1',
      [store.targetDigest('email',target)]);
    assert.equal(db.rowCount,1);
    assert.equal(db.rows[0].state,'active');
    assert.equal(db.rows[0].code_hmac.includes(d.sent[0].code),false);
    assert.equal(JSON.stringify(db.rows[0]).includes(target),false);
    const result=await store.verify({purpose:'signup_email',channel:'email',target,
      code:d.sent[0].code,ip:'203.0.113.11'});
    assert.equal(result.ok,true);
    assert.match(result.proof,/^[A-Za-z0-9_-]{43}$/);
    await assert.rejects(store.verify({purpose:'signup_email',channel:'email',target,
      code:d.sent[0].code,ip:'203.0.113.11'}),e=>e.code==='OTP_ALREADY_USED');
  });

  await t.test('six wrong email codes trigger the timed lock and block new sends',async()=>{
    const target=unique('wrong'),d=capture();
    await store.issue({purpose:'login',channel:'email',target,ip:'203.0.113.12',deliver:d.deliver});
    let wrong='000000';if(d.sent[0].code===wrong)wrong='999999';
    for(let i=1;i<=6;i++){
      const result=await store.verify({purpose:'login',channel:'email',target,code:wrong,ip:'203.0.113.12'});
      assert.equal(result.ok,false);
      assert.equal(result.attemptsRemaining,6-i);
      if(i===6)assert.ok(result.retryAfter>=599);
    }
    await assert.rejects(store.verify({purpose:'login',channel:'email',target,
      code:d.sent[0].code,ip:'203.0.113.12'}),e=>e.code==='OTP_LOCKED');
    const row=await store.pool.query('SELECT attempt_count,state FROM otp_challenges WHERE target_hash=$1',
      [store.targetDigest('email',target)]);
    assert.equal(row.rows[0].attempt_count,5);
    assert.equal(row.rows[0].state,'locked');
    const lockKey=store.guessKey(store.targetDigest('email',target));
    await assert.rejects(store.issue({purpose:'login',channel:'email',target,ip:'203.0.113.12',deliver:d.deliver}),{code:'OTP_LOCKED'});
    assert.equal(d.sent.length,1);
    await store.pool.query("UPDATE otp_rate_buckets SET expires_at=now() WHERE bucket_key=$1",[lockKey]);
    await expireSendCooldown(store,store.targetDigest('email',target));
    await store.issue({purpose:'login',channel:'email',target,ip:'203.0.113.12',deliver:d.deliver});
    assert.equal((await store.verify({purpose:'login',channel:'email',target,ip:'203.0.113.12',code:d.sent.at(-1).code})).ok,true);
  });

  await t.test('simultaneous resend permits only one provider delivery',async()=>{
    const target=unique('resend'),d=capture();
    const attempts=await Promise.allSettled([1,2].map(n=>store.issue({
      purpose:'signup_email',channel:'email',target,ip:'198.51.100.21',deliver:d.deliver
    })));
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(attempts.filter(x=>x.status==='rejected'&&x.reason.code==='RESEND_COOLDOWN').length,1);
    assert.equal(d.sent.length,1);
  });

  await t.test('simultaneous verification only succeeds once, even across workers',async()=>{
    const target=unique('concurrent'),d=capture();
    await store.issue({purpose:'login',channel:'email',target,ip:'203.0.113.22',deliver:d.deliver});
    const second=await makeStore();
    const results=await Promise.allSettled([store,second].map(s=>s.verify({
      purpose:'login',channel:'email',target,code:d.sent[0].code,ip:'203.0.113.22'
    })));
    assert.equal(results.filter(x=>x.status==='fulfilled'&&x.value.ok).length,1);
    assert.equal(results.filter(x=>x.status==='rejected'&&x.reason.code==='OTP_ALREADY_USED').length,1);
  });

  await t.test('expired challenge cannot verify',async()=>{
    const target=unique('expired'),d=capture();
    await store.issue({purpose:'login',channel:'email',target,ip:'203.0.113.23',deliver:d.deliver});
    await store.pool.query("UPDATE otp_challenges SET expires_at=now()-interval '1 second' WHERE target_hash=$1",
      [store.targetDigest('email',target)]);
    await assert.rejects(store.verify({purpose:'login',channel:'email',target,
      code:d.sent[0].code,ip:'203.0.113.23'}),e=>e.code==='OTP_EXPIRED');
  });

  await t.test('provider rejection fails closed and never leaves active challenge',async()=>{
    const target=unique('fail');
    await assert.rejects(store.issue({purpose:'signup_email',channel:'email',target,
      ip:'198.51.100.38',deliver:async()=>{throw Error('provider timeout');}}),
    e=>e.code==='DELIVERY_UNAVAILABLE');
    const r=await store.pool.query('SELECT state FROM otp_challenges WHERE target_hash=$1',
      [store.targetDigest('email',target)]);
    assert.equal(r.rows[0].state,'failed');
  });

  await t.test('both registration proofs redeemed atomically and never twice',async()=>{
    const email=unique('register'),phone='9876501234',di=capture(),dp=capture();
    await store.issue({purpose:'signup_email',channel:'email',target:email,ip:'203.0.113.31',deliver:di.deliver});
    await store.issue({purpose:'signup_phone',channel:'sms',target:phone,ip:'203.0.113.31',deliver:dp.deliver});
    const e=await store.verify({purpose:'signup_email',channel:'email',target:email,
      code:di.sent[0].code,ip:'203.0.113.31'});
    const p=await store.verify({purpose:'signup_phone',channel:'sms',target:phone,
      code:dp.sent[0].code,ip:'203.0.113.31'});
    const payload={email,emailProof:e.proof,phone,phoneProof:p.proof};
    const first=await Promise.allSettled([store.consumeRegistration(payload),store.consumeRegistration(payload)]);
    assert.equal(first.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(first.filter(x=>x.status==='rejected'&&x.reason.code==='VERIFICATION_REQUIRED').length,1);
  });

  await t.test('IP rate limit shared across targets',async()=>{
    let blocked=false;
    for(let i=0;i<12;i++){
      try{
        await store.issue({purpose:'login',channel:'email',target:unique('ratelimit'),ip:'192.0.2.98',
          deliver:async()=>({accepted:true})});
      }catch(e){if(e.code==='RATE_LIMITED'){blocked=true;break;}throw e;}
    }
    assert.equal(blocked,true);
  });
  await t.test('unknown account lookups are IP and identifier limited in shared PostgreSQL',async()=>{
    const identifier=unique('unknown-login');
    const ip='192.0.2.211';
    await store.throttleLoginLookup({identifier,ip});
    // The second request within 60s is blocked equally for existing and
    // nonexistent identifiers without checking account existence.
    await assert.rejects(
      store.throttleLoginLookup({identifier,ip}),
      e=>e.code==='RATE_LIMITED' && e.status===429
    );
    let capped=false;
    for(let i=0;i<15;i++){
      try{
        await store.throttleLoginLookup({identifier:unique('random-login'),ip:'192.0.2.212'});
      }catch(e){
        if(e.code==='RATE_LIMITED'){capped=true;break;}
        throw e;
      }
    }
    assert.equal(capped,true);
  });

  await Promise.all(stores.map(s=>s.close()));
});

test('provider failure permits a valid retry only after the PostgreSQL OTP cooldown',{
  skip:!connectionString?'OTP_DATABASE_URL test database required':false
},async()=>{
  const store=await makeStore();
  const target=unique('provider-failed');
  const ip='203.0.113.119';
  await assert.rejects(store.issue({purpose:'signup_email',channel:'email',target,ip,
    deliver:async()=>{throw Error('synthetic provider outage');}
  }),error=>error.code==='DELIVERY_UNAVAILABLE');
  const failed=await store.pool.query(
    'SELECT state FROM otp_challenges WHERE target_hash=$1',[store.targetDigest('email',target)]);
  assert.equal(failed.rows[0].state,'failed');
  const captureCode=capture();
  await assert.rejects(store.issue({purpose:'signup_email',channel:'email',target,ip,deliver:captureCode.deliver}),isCooldown);
  await expireSendCooldown(store,store.targetDigest('email',target));
  const issued=await store.issue({purpose:'signup_email',channel:'email',target,ip,
    deliver:captureCode.deliver
  });
  assert.equal(issued.ok,true);
  assert.equal(captureCode.sent.length,1);
  const good=await store.verify({purpose:'signup_email',channel:'email',target,
    code:captureCode.sent[0].code,ip});
  assert.equal(good.ok,true);
  await store.close();
});

test('Transactional email adapter requires credentials and validates response',async()=>{
  assert.equal(configured({}),false);
  const env={EMAIL_PROVIDER:'resend',RESEND_API_KEY:'test-only',EMAIL_FROM:'CampusPool <verified@example.org>'};
  let called=0;
  const result=await sendOtpEmail('example@students.mituniversity.edu.in','123456',{
    env,fetchImpl:async(url,init)=>{
      called++;
      assert.equal(url,'https://api.resend.com/emails');
      assert.equal(init.headers.Authorization,'Bearer test-only');
      const body=JSON.parse(init.body);
      assert.match(body.text,/123456/);
      assert.match(body.html,/123456/);
      assert.equal(body.to[0],'example@students.mituniversity.edu.in');
      return {ok:true,json:async()=>({id:'fake-id'})};
    }});
  assert.equal(called,1);
  assert.equal(result.accepted,true);
  await assert.rejects(sendOtpEmail('example@students.mituniversity.edu.in','123456',{
    env,fetchImpl:async()=>({ok:false,status:403})}),/EMAIL_PROVIDER_REJECTED/);
  await assert.rejects(sendOtpEmail('example@students.mituniversity.edu.in','123456'),/EMAIL_PROVIDER_NOT_CONFIGURED/);
});


test('Stage 1 API contract: email signup, phone signup, registration and login', {
  skip:!connectionString?'OTP_DATABASE_URL test database required':false
},async()=>{
  const {handlePgAuth}=require('./stage1-otp/auth-routes');
  const store=await makeStore();
  const email=unique('complete-flow'),phone='9123456788';
  const profiles=[];
  const emailCodes=[],smsCodes=[];
  const failedEmail=unique('unavailable');
  const mockDb={
    getProfiles:()=>profiles,
    getProfileByEmail:identifier=>profiles.find(x=>x.email===identifier)||null,
    getProfileByIdentifier:identifier=>profiles.find(x=>x.email===identifier||x.phone===identifier)||null,
    checkUniqueness:(_name,identifier,mobile)=>({
      unique:!profiles.some(x=>x.email===identifier||x.phone===mobile)
    }),
    createProfile:details=>{
      if(profiles.some(x=>x.email===details.email)) throw Error('duplicate');
      const user={...details,id:crypto.randomUUID(),isVerified:true};
      profiles.push(user);return user;
    }
  };
  const mailProvider={
    configured:()=>true,
    sendOtpEmail:async(target,code)=>{
      if(target===failedEmail)return {accepted:false};
      emailCodes.push({target,code});return {accepted:true};
    }
  };
  const smsDeliveryProvider={
    isConfigured:()=>true,
    sendOtpSms:async(target,code)=>{smsCodes.push({target,code});return {accepted:true};}
  };
  let sessions=0;
  const call=async (pathname,body)=>{
    let status=null,output=null;
    const handled=await handlePgAuth({
      pathname,method:'POST',parseBody:async()=>body,
      sendJson:(code,payload)=>{status=code;output=payload;},
      db:mockDb,setSessionCookie:()=>{sessions++;return true;},
      getClientIp:()=> '198.51.100.177',store,mailProvider,smsDeliveryProvider
    });
    assert.equal(handled,true);
    return {status,...output};
  };

  const failedSend=await call('/api/auth/send-email-otp',{name:'Sample Student',email:failedEmail,phone});
  assert.equal(failedSend.status,503);
  assert.ok(hasSendWait(failedSend));
  assert.match(failedSend.message,/Try again in/);
  const earlySend=await call('/api/auth/send-email-otp',{name:'Sample Student',email:failedEmail,phone});
  assert.equal(earlySend.status,429);
  assert.ok(hasSendWait(earlySend));

  const requestEmail=await call('/api/auth/send-email-otp',{name:'Sample Student',email,phone});
  assert.equal(requestEmail.status,200);
  // The HTTPS provider accepted the API request, but no inbox receipt has
  // been independently observed. Never claim final delivery in public API.
  assert.equal(requestEmail.providerAccepted,true);
  assert.equal(requestEmail.deliveredToInbox,undefined);
  assert.match(requestEmail.message,/provider/i);
  assert.equal(emailCodes.length,1);
  const verifiedEmail=await call('/api/auth/verify-email-otp',{email,otp:emailCodes[0].code});
  assert.equal(verifiedEmail.status,200);
  assert.equal(verifiedEmail.isLogin,false);
  assert.match(verifiedEmail.emailToken,/^[A-Za-z0-9_-]{43}$/);
  const replayEmail=await call('/api/auth/verify-email-otp',{email,otp:emailCodes[0].code});
  assert.equal(replayEmail.status,400);

  const requestPhone=await call('/api/auth/send-phone-otp',{phone:'+91 '+phone});
  assert.equal(requestPhone.status,200);
  assert.equal(smsCodes.length,1);
  const verifiedPhone=await call('/api/auth/verify-phone-otp',{phone,otp:smsCodes[0].code});
  assert.equal(verifiedPhone.status,200);

  const registered=await call('/api/auth/register',{
    name:'Sample Student',email,phone,dept:'Engineering',
    emailToken:verifiedEmail.emailToken,phoneToken:verifiedPhone.phoneToken
  });
  assert.equal(registered.status,201);
  assert.equal(profiles.length,1);
  assert.equal(sessions,1);
  const replayRegister=await call('/api/auth/register',{
    name:'Sample Student',email,phone,dept:'Engineering',
    emailToken:verifiedEmail.emailToken,phoneToken:verifiedPhone.phoneToken
  });
  assert.equal(replayRegister.status,409);
  assert.equal(profiles.length,1);

  const earlySignIn=await call('/api/auth/login-request',{identifier:phone});
  assert.equal(earlySignIn.status,200);
  assert.equal(emailCodes.length,1,'phone login shares the email delivery cooldown without revealing the account');
  await expireSendCooldown(store,store.targetDigest('email',email));
  const signIn=await call('/api/auth/login-request',{identifier:email});
  assert.equal(signIn.status,200);
  assert.deepEqual(earlySignIn,signIn);
  assert.equal(emailCodes.length,2);
  const signedIn=await call('/api/auth/verify-email-otp',{email,otp:emailCodes[1].code});
  assert.equal(signedIn.status,200);
  assert.equal(signedIn.isLogin,true);
  assert.equal(sessions,2);
  await store.close();
});


test('PostgreSQL identity lookup never maps email-local phone digits to another account',async()=>{
  const {PgIdentity}=require('./stage1-otp/identity');
  const queries=[];
  const store={pool:{query:async(sql,params)=>{
    queries.push({sql,params});
    return {rows:[]};
  }}};
  const identity=new PgIdentity(store);
  const digitEmail='9123456788@students.mituniversity.edu.in';
  assert.equal(await identity.getProfileByIdentifier(digitEmail),null);
  assert.equal(queries.length,1);
  assert.match(queries[0].sql,/WHERE email=\$1 LIMIT 1/);
  assert.doesNotMatch(queries[0].sql,/phone/);
  assert.deepEqual(queries[0].params,[digitEmail]);

  assert.equal(await identity.getProfileByIdentifier('+91 9123456788'),null);
  assert.equal(queries.length,2);
  assert.match(queries[1].sql,/WHERE phone=\$1 LIMIT 1/);
  assert.doesNotMatch(queries[1].sql,/email=/);
  assert.deepEqual(queries[1].params,['9123456788']);

  // An entirely different identifier must not be resolved via accidental
  // substring matching or an ambiguous OR predicate.
  assert.equal(await identity.getProfileByIdentifier('student@mituniversity.edu.in'),null);
  assert.equal(queries.length,3);
  assert.deepEqual(queries[2].params,['student@mituniversity.edu.in']);
});

test('Twilio Verify exact challenge binding in disposable PostgreSQL', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const store=await makeStore();
  t.after(()=>store.close());
  const phone='6'+crypto.randomInt(100000000,1000000000);
  const sid='VE'+crypto.randomBytes(16).toString('hex');
  const createdAt=Date.now()-1000;
  const fixture={purpose:'signup_phone',channel:'sms',target:phone,ip:'203.0.113.95'};
  let status='invalid',checks=0;
  const remote={service:()=>'VA'+'e'.repeat(32),start:async()=>({sid,createdAt}),
    check:async (target,exactSid)=>{assert.equal(target,phone);assert.equal(exactSid,sid);checks++;return status;}};
  const hash=store.targetDigest('sms',phone);
  const read=async()=> (await store.pool.query("SELECT id,state,attempt_count,proof_hash,expires_at FROM otp_challenges WHERE purpose='signup_phone' AND channel='sms' AND target_hash=$1",[hash])).rows[0];
  try{
    const issued=await store.issue({...fixture,remote});
    assert.ok(issued.expiresInSeconds<=300);
    assert.equal((await store.verify({...fixture,remote,code:'123456'})).error,'INVALID_OTP');
    const prev=await read();
    await expireSendCooldown(store,hash);
    await store.issue({...fixture,remote});
    const current=await read();
    assert.equal(current.attempt_count,1);
    assert.equal(+current.expires_at,+prev.expires_at);
    status='approved';
    const proof=await store.verify({...fixture,remote,code:'123456'});
    assert.match(proof.proof,/^[A-Za-z0-9_-]{43}$/);
    assert.equal((await read()).state,'verified');
    await assert.rejects(store.verify({...fixture,remote,code:'123456'}),{code:'OTP_ALREADY_USED'});
    assert.equal(checks,2);
  }finally{
    await store.pool.query("DELETE FROM otp_challenges WHERE purpose='signup_phone' AND channel='sms' AND target_hash=$1",[hash]);
  }
});

test('Twilio uncertain resend does not reset a locked challenge in disposable PostgreSQL', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const store=await makeStore();
  t.after(()=>store.close());
  const phone='6'+crypto.randomInt(100000000,1000000000);
  let sid='VE'+crypto.randomBytes(16).toString('hex'), createdAt=Date.now()-1000, uncertain=false;
  let checks=0;
  const remote={service:()=>'VA'+'e'.repeat(32),
    start:async()=>{if(uncertain)throw Error('Synthetic timeout');return {sid,createdAt};},
    check:async()=>{checks++;return 'invalid';}};
  const fixture={purpose:'signup_phone',channel:'sms',target:phone,ip:'203.0.113.96',remote};
  const hash=store.targetDigest('sms',phone);
  const read=async()=> (await store.pool.query('SELECT id,code_hmac,state,attempt_count,expires_at FROM otp_challenges WHERE target_hash=$1',[hash])).rows[0];
  const allowResend=()=>expireSendCooldown(store,hash);
  try{
    await store.issue(fixture);
    for(let n=0;n<6;n++)await store.verify({...fixture,code:'123456'});
    const old=await read(); assert.equal(old.state,'locked');
    await allowResend();
    await assert.rejects(store.issue(fixture),{code:'OTP_LOCKED'});
    await store.pool.query('UPDATE otp_rate_buckets SET expires_at=now() WHERE bucket_key=$1',[store.guessKey(hash)]);
    uncertain=true;
    await assert.rejects(store.issue(fixture),{code:'DELIVERY_UNAVAILABLE'});
    assert.deepEqual(await read(),old);
    await assert.rejects(store.verify({...fixture,code:'123456'}),{code:'OTP_LOCKED'});
    assert.equal(checks,6);
    await allowResend();uncertain=false;
    await assert.rejects(store.issue(fixture),{code:'OTP_LOCKED'});
    assert.deepEqual(await read(),old);
    await allowResend();
    sid='VE'+crypto.randomBytes(16).toString('hex');createdAt=Date.now();
    assert.equal((await store.issue(fixture)).ok,true);
    const fresh=await read();assert.equal(fresh.attempt_count,0);assert.equal(fresh.state,'active');assert.notEqual(fresh.id,old.id);
  }finally{
    await store.pool.query('DELETE FROM otp_challenges WHERE target_hash=$1',[hash]);
  }
});

test('email and phone enforce a 60-second gap and four sends per ten-minute window', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const store=await makeStore();
  t.after(()=>store.close());
  for(const [channel,target,purpose] of [['email',unique('resend-budget'),'signup_email'],['sms','6'+crypto.randomInt(100000000,1000000000),'signup_phone']]){
    const hash=store.targetDigest(channel,target),d=capture();
    const input={channel,target,purpose,ip:'198.51.100.122',deliver:d.deliver};
    assert.equal((await store.issue(input)).resendAfterSeconds,60);
    await assert.rejects(store.issue(input),isCooldown);
    for(let i=0;i<2;i++){
      await expireSendCooldown(store,hash);
      await store.issue(input);
    }
    await expireSendCooldown(store,hash);
    await assert.rejects(store.issue(input),{code:'RATE_LIMITED'});
    assert.equal(d.sent.length,3,'rejected early resend also counts against the shared abuse budget');
  }
});

test('new email code preserves earlier guesses and the correct sixth code can still succeed', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const store=await makeStore();t.after(()=>store.close());
  const target=unique('carry-guess'),d=capture();
  const f={purpose:'signup_email',channel:'email',target,ip:'198.51.100.123'};
  await store.issue({...f,deliver:d.deliver});
  const miss=await store.verify({...f,code:d.sent[0].code==='000000'?'999999':'000000'});
  assert.equal(miss.attemptsRemaining,5);
  await expireSendCooldown(store,store.targetDigest('email',target));
  await store.issue({...f,deliver:d.deliver});
  for(let i=0;i<4;i++)assert.equal((await store.verify({...f,code:d.sent[1].code==='000000'?'999999':'000000'})).attemptsRemaining,4-i);
  assert.equal((await store.verify({...f,code:d.sent[1].code})).ok,true);
});

test('email cooldown is shared by login and signup across workers and normalized addresses', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const a=await makeStore(),b=await makeStore(),target=unique('contact-cooldown'),d=capture();
  t.after(()=>Promise.all([a.close(),b.close()]));
  const f={channel:'email',target,ip:'198.51.100.124',deliver:d.deliver};
  const results=await Promise.allSettled([
    a.issue({...f,purpose:'login'}),
    b.issue({...f,target:' '+target.toUpperCase()+' ',purpose:'signup_email'})
  ]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected'&&isCooldown(r.reason)).length,1);
  assert.equal(d.sent.length,1);
  await b.issue({...f,target:unique('other-contact'),purpose:'signup_email'});
  await expireSendCooldown(a,a.targetDigest('email',target));
  const otherPurpose=d.sent[0].purpose==='login'?'signup_email':'login';
  await b.issue({...f,purpose:otherPurpose});
  assert.equal(d.sent.length,3);
  assert.equal(d.sent[2].purpose,otherPurpose);
});

test('email rejection or uncertain delivery keeps the cooldown for either email purpose', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const a=await makeStore(),b=await makeStore();
  t.after(()=>Promise.all([a.close(),b.close()]));
  for(const deliver of [async()=>({accepted:false}),async()=>{throw Error('synthetic timeout');}]){
    const target=unique('email-failure-cooldown'),hash=a.targetDigest('email',target),d=capture();
    const f={channel:'email',target,ip:'198.51.100.125'};
    await assert.rejects(a.issue({...f,purpose:'signup_email',deliver}),isDeliveryWait);
    await assert.rejects(b.issue({...f,purpose:'signup_email',deliver:d.deliver}),isCooldown);
    await assert.rejects(b.issue({...f,purpose:'login',deliver:d.deliver}),isCooldown);
    assert.equal(d.sent.length,0);
    await expireSendCooldown(a,hash);
    assert.equal((await b.issue({...f,purpose:'login',deliver:d.deliver})).ok,true);
    assert.equal(d.sent.length,1);
  }
});

test('uncertain SMS send keeps the contact cooldown before another provider call', {skip:!connectionString?'OTP_DATABASE_URL test database required':false},async t=>{
  const a=await makeStore(),b=await makeStore();
  t.after(()=>Promise.all([a.close(),b.close()]));
  const target='6'+crypto.randomInt(100000000,1000000000);
  const f={channel:'sms',target,purpose:'signup_phone',ip:'198.51.100.126'};
  let calls=0;
  const remote={service:()=>'VA'+'e'.repeat(32),start:async()=>{
    if(++calls===1)throw Error('synthetic timeout');
    return {sid:'VE'+'f'.repeat(32),createdAt:Date.now()};
  }};
  await assert.rejects(a.issue({...f,remote}),isDeliveryWait);
  await assert.rejects(b.issue({...f,target:'+91 '+target,remote}),isCooldown);
  assert.equal(calls,1);
  await expireSendCooldown(a,a.targetDigest('sms',target));
  assert.equal((await b.issue({...f,remote})).ok,true);
  assert.equal(calls,2);
});
