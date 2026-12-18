'use strict';

// Verify staging never hydrates user or ride records from tracked legacy files.
// This uses a temporary SQLite file, not a live Supabase/Render database.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const SqliteCampusDatabase=require('./database');

test('staging never imports legacy student identities or ride records',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'campuspool-staging-isolation-'));
  const dbPath=path.join(dir,'test.db');
  const previous=process.env.APP_ENV;
  let db;
  try{
    process.env.APP_ENV='staging';
    db=new SqliteCampusDatabase(dbPath);
    assert.deepEqual(db.getProfiles(),[]);
    assert.deepEqual(db.getRides(),[]);
    const records=db.db.prepare('SELECT count(*) AS n FROM profiles').get();
    assert.equal(records.n,0);
    const rides=db.db.prepare('SELECT count(*) AS n FROM rides').get();
    assert.equal(rides.n,0);
  }finally{
    if(db?.db)db.db.close();
    if(previous===undefined)delete process.env.APP_ENV;
    else process.env.APP_ENV=previous;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('staging TLS uses a specific Supabase CA without bypassing verification',()=>{
  const config=fs.readFileSync(path.join(__dirname,'render-staging.yaml'),'utf8');
  const pool=fs.readFileSync(path.join(__dirname,'stage1-otp','pg-store.js'),'utf8');
  assert.match(config,/key: OTP_DB_SSL\s*\n\s*value: ["']true["']/);
  assert.match(config,/key: NODE_EXTRA_CA_CERTS\s*\n\s*value: \/etc\/secrets\/campuspool-supabase-ca\.crt/);
  assert.match(pool,/rejectUnauthorized:\s*true/);
  assert.doesNotMatch(pool,/rejectUnauthorized:\s*false/);
  assert.doesNotMatch(config,/NODE_TLS_REJECT_UNAUTHORIZED/);
});

test('staging docs never pin the known broken Node 22.12.0 runtime',()=>{
  const config=fs.readFileSync(path.join(__dirname,'render-staging.yaml'),'utf8');
  assert.match(config,/key: NODE_VERSION\s*\n\s*value: ["']22\.23\.2["']/);
  assert.doesNotMatch(config,/22\.12\.0/);
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'package.json'),'utf8'));
  assert.equal(pkg.engines.node,'>=22.14.0');
});


const {createTesterAccess, sendTesterEntry}=require('./stage1-otp/tester-access');
const testSettings={
  APP_ENV:'staging', NODE_ENV:'production', AUTH_OTP_BACKEND:'postgres',
  STAGING_TESTER_ACCESS:'approved-email', STAGING_TESTER_ORIGIN:'https://staging.example.invalid',
  STAGING_TESTER_EMAILS:'tester@example.invalid'
};
test('approved-tester mode is opt-in and fails closed without a valid staging configuration',()=>{
  assert.equal(createTesterAccess({APP_ENV:'staging'}),null);
  for(const changes of [
    {APP_ENV:'production'}, {NODE_ENV:'test'}, {AUTH_OTP_BACKEND:'sqlite'},
    {STAGING_TESTER_ORIGIN:'http://staging.example.invalid'},
    {STAGING_TESTER_ORIGIN:'https://staging.example.invalid/path'},
    {STAGING_TESTER_EMAILS:''}, {STAGING_TESTER_EMAILS:'tester@example.invalid,tester@example.invalid'}
  ]) assert.throws(()=>createTesterAccess({...testSettings,...changes}));
});
test('the link grants no access; the allowlist and verified session are both required',()=>{
  const gate=createTesterAccess(testSettings);
  assert.equal(gate.isEntry('GET','/'),true);
  assert.equal(gate.isEntry('HEAD','/index.html'),true);
  assert.equal(gate.isEntry('GET','/campuspool.css'),false);
  assert.equal(gate.isCanonicalHost('staging.example.invalid'),true);
  assert.equal(gate.isCanonicalHost('elsewhere.example.invalid'),false);
  assert.equal(gate.isSameOrigin('https://staging.example.invalid'),true);
  assert.equal(gate.isSameOrigin(undefined),false);
  assert.equal(gate.isLogin('POST','/api/auth/verify-email-otp'),true);
  assert.equal(gate.isLogin('POST','/api/auth/register'),false);
  assert.equal(gate.isApprovedSession(null),false);
  assert.equal(gate.isApprovedSession({isVerified:false,email:'tester@example.invalid'}),false);
  assert.equal(gate.isApprovedSession({isVerified:true,email:'not-approved@example.invalid'}),false);
  assert.equal(gate.isApprovedSession({isVerified:true,email:'Tester@Example.Invalid'}),true);
  assert.equal(createTesterAccess({...testSettings,STAGING_TESTER_EMAILS:'other@example.invalid'})
    .isApprovedSession({isVerified:true,email:'tester@example.invalid'}),false);
});
test('unknown emails never reach delivery and get the same acknowledgement',async()=>{
  const gate=createTesterAccess(testSettings);
  async function run(identifier) {
    const delivered=[];
    const result=await gate.dispatch({
      pathname:'/api/auth/login-request', parseBody:async()=>({identifier}),
      sendJson:(status,body)=>({status,body}),
      getProfile:()=>assert.fail('not used for request dispatch'),
      forward:(body,reply)=>{delivered.push(body.identifier);return reply(200,{success:true});}
    });
    return {result,delivered};
  }
  const denied=await run('not-approved@example.invalid');
  const allowed=await run(' Tester@Example.Invalid ');
  assert.deepEqual(denied.result,allowed.result);
  assert.deepEqual(denied.delivered,[]);
  assert.deepEqual(allowed.delivered,['tester@example.invalid']);
});
test('verification is limited to the exact preapproved verified login identity',async()=>{
  const gate=createTesterAccess(testSettings);
  async function run(email,isLoginFlow,profile) {
    const forwarded=[];
    const result=await gate.dispatch({
      pathname:'/api/auth/verify-email-otp', parseBody:async()=>({email,otp:'123456',isLoginFlow}),
      sendJson:(status,body)=>({status,body}), getProfile:async()=>profile,
      forward:(body,reply)=>{forwarded.push(body);return reply(200,{success:true,isLogin:true});}
    });
    return {result,forwarded};
  }
  for(const [email,login,profile] of [
    ['not-approved@example.invalid',true,{isVerified:true,email:'not-approved@example.invalid'}],
    ['tester@example.invalid',false,{isVerified:true,email:'tester@example.invalid'}],
    ['tester@example.invalid',true,null],
    ['tester@example.invalid',true,{isVerified:false,email:'tester@example.invalid'}],
    ['tester@example.invalid',true,{isVerified:true,email:'other@example.invalid'}]
  ]) assert.equal((await run(email,login,profile)).forwarded.length,0);
  const result=await run('tester@example.invalid',true,{isVerified:true,email:'tester@example.invalid'});
  assert.equal(result.result.status,200);
  assert.deepEqual(result.forwarded,[{email:'tester@example.invalid',otp:'123456',isLoginFlow:true}]);
});
test('staging entry is a non-cacheable sign-in form without accounts or secrets',()=>{
  const result={};
  const res={writeHead:(status,headers)=>Object.assign(result,{status,headers}),end:body=>result.body=body};
  sendTesterEntry(res,'GET');
  assert.equal(result.status,200);
  assert.equal(result.headers['Cache-Control'],'no-store');
  assert.match(result.headers['Content-Security-Policy'],/frame-ancestors 'none'/);
  assert.match(result.body,/Approved email/);
  assert.match(result.body,/autocomplete="one-time-code"/);
  assert.doesNotMatch(result.body,/tester@example.invalid|STAGING_TESTER_EMAILS|Basic realm/);
  sendTesterEntry(res,'HEAD');
  assert.equal(result.body,undefined);
});
