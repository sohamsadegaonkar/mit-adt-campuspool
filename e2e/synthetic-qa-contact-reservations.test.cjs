'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {allowed,reserveContacts,reconcileReservation}=require('../ops/qa-preview/gateway.cjs');
const prior={email:'qa-original@students.mituniversity.edu.in',phone:'6000000220'};
const changed={email:prior.email,phone:'6000000221'};
const other={email:'qa-another@mituniversity.edu.in',phone:'6000000222'};
const fixture=()=>({contacts:{email:new Set([prior.email]),phone:new Set([prior.phone])}});
const registry=()=>({email:new Set([prior.email]),phone:new Set([prior.phone])});
const url={search:'',searchParams:new URLSearchParams()};
const authResponse=(status,registration)=>({status,body:Buffer.from(JSON.stringify({
  success:status===200||status===201,registration:registration?{...registration,emailVerified:true,phoneVerified:false}:null,
}))});
const sameDraft={...prior,emailVerified:true,phoneVerified:false};
test('a staged edit retains earlier contact access and does not grant use of the unsaved number',()=>{
  const c=fixture(), owners=registry();
  const p=reserveContacts(owners,c,changed).reservation;
  assert.ok(p&&owners.phone.has(changed.phone));
  assert.deepEqual([...c.contacts.phone],[prior.phone]);
  assert.equal(allowed(c,'registration-contacts',changed,url,p),true);
  assert.equal(allowed(c,'send-email-otp',prior,url),true);
  assert.equal(allowed(c,'send-phone-otp',{phone:changed.phone},url),false);
  assert.equal(allowed(c,'login-request',{identifier:changed.phone},url),false);
});
test('definitive rejections release only the new claim and leave the existing contacts usable',()=>{
  for(const status of [400,403,409,415,422,429]){
    const c=fixture(), owners=registry();
    reserveContacts(owners,c,changed);
    assert.equal(reconcileReservation(owners,c,'registration-contacts',authResponse(status)), 'rejected');
    assert.equal(c.provisional,null);
    assert.deepEqual([...c.contacts.phone],[prior.phone]);
    assert.deepEqual([...c.contacts.email],[prior.email]);
    assert.equal(owners.phone.has(changed.phone),false);
    assert.ok(reserveContacts(owners,c,changed).reservation,'a repeat is not charged a contact slot');
  }
});
test('an ordinary already-started reply is an authoritative no-write result',()=>{
  const c=fixture(), owners=registry();
  reserveContacts(owners,c,changed);
  assert.equal(reconcileReservation(owners,c,'registration-start',authResponse(200,sameDraft)), 'rejected');
  assert.equal(owners.phone.has(changed.phone),false);
  assert.equal(c.contacts.email.has(prior.email),true);
});
test('an ambiguous save holds a lock without adding confirmed contact quota or making a second save',()=>{
  const c=fixture(), owners=registry();
  reserveContacts(owners,c,changed);
  assert.equal(reconcileReservation(owners,c,'registration-contacts',authResponse(503)), 'pending');
  assert.equal(c.contacts.phone.has(changed.phone),false);
  assert.equal(owners.phone.has(changed.phone),true);
  assert.equal(reserveContacts(owners,c,other).status,409);
  assert.equal(reconcileReservation(owners,c,'registration-status',authResponse(200,sameDraft)), 'pending');
  assert.equal(reconcileReservation(owners,c,'registration-status',authResponse(200,null)), 'pending');
  assert.equal(owners.phone.has(changed.phone),true);
});
test('an exact authoritative readback settles an uncertain write once and preserves the earlier email',()=>{
  const c=fixture(), owners=registry();
  reserveContacts(owners,c,changed);
  assert.equal(reconcileReservation(owners,c,'registration-contacts',{status:200,body:Buffer.from('{')}), 'pending');
  const read=authResponse(200,changed);
  assert.equal(reconcileReservation(owners,c,'registration-status',read),'confirmed');
  assert.equal(c.provisional,null);
  assert.deepEqual([...c.contacts.email],[prior.email]);
  assert.deepEqual([...c.contacts.phone],[prior.phone,changed.phone]);
  assert.equal(reconcileReservation(owners,c,'registration-status',read),'none');
});
test('a pending new contact is exclusive across cases until a definitive rejection releases it',()=>{
  const a=fixture(),b={contacts:{email:new Set(),phone:new Set()}},owners=registry();
  assert.ok(reserveContacts(owners,a,other).reservation);
  assert.equal(reserveContacts(owners,b,other).status,422);
  assert.equal(reconcileReservation(owners,a,'registration-contacts',authResponse(422)),'rejected');
  assert.ok(reserveContacts(owners,b,other).reservation);
  assert.equal(reconcileReservation(owners,b,'registration-start',authResponse(201,other)),'confirmed');
  assert.equal(reserveContacts(owners,a,other).status,422);
});
test('a definitively rejected edit at the last free slot leaves capacity for a subsequent successful edit',()=>{
  const c=fixture(), owners=registry();
  for(const v of ['6000000230','6000000231','6000000232']){
    const pair={email:prior.email,phone:v};
    assert.ok(reserveContacts(owners,c,pair).reservation);
    assert.equal(reconcileReservation(owners,c,'registration-contacts',authResponse(200,pair)),'confirmed');
  }
  assert.equal(c.contacts.phone.size,4);
  reserveContacts(owners,c,changed);
  assert.equal(reconcileReservation(owners,c,'registration-contacts',authResponse(403)),'rejected');
  assert.equal(c.contacts.phone.size,4);
  assert.ok(reserveContacts(owners,c,other).reservation);
  assert.equal(reconcileReservation(owners,c,'registration-contacts',authResponse(200,other)),'confirmed');
  assert.equal(c.contacts.phone.size,5);
});
