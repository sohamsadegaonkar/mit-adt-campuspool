'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {PgOtpStore}=require('./stage1-otp/pg-store');
const {RegistrationDrafts}=require('./stage1-otp/registration-drafts');

// Pure defensive checks. No provider, app endpoints or database is contacted.
const store=new PgOtpStore({pool:{},hmacKey:'synthetic-only-recovery-binding-assertion'});
const drafts=new RegistrationDrafts(store,{}, {ttlSeconds:3600});
const draftA='00000000-0000-4000-8000-000000000001';
const draftB='00000000-0000-4000-8000-000000000002';
for(const [purpose,channel,target] of [
  ['signup_recovery_email','email','fixture@students.mituniversity.edu.in'],
  ['signup_recovery_phone','sms','6000000000']
]){
  test(channel+' local recovery digest is scoped to the eligible draft and separate from signup',()=>{
    const hash=store.targetDigest(channel,target);
    const first=store.recoveryCodeDigest('fixture',purpose,channel,hash,'123456',draftA);
    assert.match(first,/^[0-9a-f]{64}$/);
    assert.equal(first,store.recoveryCodeDigest('fixture',purpose,channel,hash,'123456',draftA));
    assert.notEqual(first,store.recoveryCodeDigest('fixture',purpose,channel,hash,'123456',draftB));
    assert.notEqual(first,store.codeDigest('fixture',purpose,channel,hash,'123456'));
  });

  test(channel+' recovery refuses absent or unresolved draft binding before writing',async()=>{
    const refuseAll={query:async()=>assert.fail('unbound recovery must not query or write')};
    assert.equal(await drafts.recoverVerifiedContact(refuseAll,{channel,target}),null);
    for(const rows of [[],[{id:draftB}],[{id:draftA},{id:draftB}]]){
      let reads=0;
      const fixture={query:async sql=>{
        assert.match(sql,/^SELECT /);
        assert.ok(++reads===1,'rejected binding makes exactly one eligibility read');
        return {rows};
      }};
      assert.equal(await drafts.recoverVerifiedContact(fixture,{channel,target,expectedDraftId:draftA}),null);
      assert.equal(reads,1);
    }
  });
}

test('recovery proof finalization requires explicit binding and successful draft revalidation',async()=>{
  const noWrites={query:async()=>assert.fail('no proof writes for an unbound or ineligible draft')};
  const args={id:'fixture',channel:'email',normalized:'fixture@students.mituniversity.edu.in'};
  await assert.rejects(store.finishProof(noWrites,{...args,recovery:{
    recoverVerifiedContact:async()=>assert.fail('missing binding must be denied before rotation')
  }}),{code:'OTP_UNAVAILABLE'});
  await assert.rejects(store.finishProof(noWrites,{...args,recoveryId:draftA,recovery:{
    recoverVerifiedContact:async(_client,request)=>{
      assert.equal(request.expectedDraftId,draftA);
      return null;
    }
  }}),{code:'OTP_UNAVAILABLE'});
});
