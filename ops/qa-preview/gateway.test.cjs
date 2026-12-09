'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {loadConfig,allowed,storeCookies}=require('./gateway.cjs');
const boundary=require('./boundary.cjs');

test('QA configuration requires opt-in, exact public name, local bind, and no provider or external database credential',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cp-qa-gateway-test.'));
  const ok={CP_QA_TEST_ONLY:'YES',CP_QA_PORT:'44180',CP_QA_BIND:'127.0.0.1',CP_QA_ORIGIN:'http://127.0.0.1:44180',CP_QA_CAPTURE_DIR:dir};
  try{
    assert.equal(loadConfig(ok).bind,'127.0.0.1');
    assert.throws(()=>loadConfig({...ok,CP_QA_TEST_ONLY:'NO'}));
    assert.throws(()=>loadConfig({...ok,OTP_DATABASE_URL:'postgres://not-used.invalid/db'}));
    assert.throws(()=>loadConfig({...ok,RESEND_API_KEY:'not-a-credential'}));
    assert.throws(()=>loadConfig({...ok,CP_QA_PORT:'4199'}));
    assert.throws(()=>loadConfig({...ok,CP_QA_BIND:'0.0.0.0',CP_QA_ORIGIN:'https://production.invalid'}));
    assert.equal(loadConfig({...ok,CP_QA_BIND:'0.0.0.0',CP_QA_ORIGIN:'https://campuspool-qa-synthetic.onrender.com'}).bind,'0.0.0.0');
    fs.chmodSync(dir,0o755);
    assert.throws(()=>loadConfig(ok));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('fake-case API does not allow another browser contact, alternate recovery target or duplicate foreign query',()=>{
  const c={email:'qa@example.invalid',phone:'6000000001'};
  const url=new URL('http://127.0.0.1:44180/api/auth/me');
  assert.equal(allowed(c,'registration-start',c,url),true);
  assert.equal(allowed(c,'registration-start',{...c,email:'second@example.invalid'},url),false);
  assert.equal(allowed(c,'registration-recovery-request',{channel:'sms',target:c.email},url),false);
  assert.equal(allowed(c,'registration-recovery-request',{channel:'sms',target:c.phone},url),true);
  assert.equal(allowed(c,'login-request',{identifier:'second@example.invalid'},url),false);
  assert.equal(allowed(c,'verify-email-otp',{email:c.email,otp:'000000'},url),true);
  url.search='?email=qa%40example.invalid&email=second%40example.invalid';
  assert.equal(allowed(c,null,{},url),false);
});
test('private app cookie jar consumes removal, rejects malformed values, and is bounded',()=>{
  const jar=new Map();
  storeCookies(jar,['session=fictional; Path=/; HttpOnly','bad=has spaces; Path=/']);
  assert.deepEqual([...jar.entries()],[['session','fictional']]);
  storeCookies(jar,['session=old; Max-Age=0']);
  assert.equal(jar.size,0);
  storeCookies(jar,Array.from({length:12},(_,i)=>'test'+i+'=synthetic'));
  assert.equal(jar.size,8);
});
test('only pinned same-origin assets and bounded synthetic tile coordinates are served',()=>{
  assert.deepEqual(boundary.assetFor('/__qa/assets/leaflet/leaflet.js'),['leaflet/leaflet.js','text/javascript; charset=utf-8']);
  assert.deepEqual(boundary.assetFor('/__qa/tiles/11/1440/910.png'),['tile.png','image/png']);
  for(const p of ['/__qa/tiles/20/1/1.png','/__qa/tiles/3/8/1.png','/__qa/tiles/3/-1/1.png',
    '/__qa/assets/leaflet/%2e%2e/launch.sh','/__qa/assets/leaflet/subdir/leaflet.js'])assert.equal(boundary.assetFor(p),null);
});
test('QA markup uses local Leaflet, no remote iframe/SMS QR resources and no navigator position path',()=>{
  const html=boundary.html(fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8'));
  assert.match(html,/src="\/__qa\/assets\/leaflet\/leaflet\.js"/);
  assert.match(html,/href="\/__qa\/assets\/leaflet\/leaflet\.css"/);
  assert.doesNotMatch(html,/cdn\.tailwindcss\.com|unpkg\.com|maps\.google\.com\/maps\?q=|api\.qrserver\.com|cartocdn\.com|navigator\.geolocation/);
  assert.match(boundary.permissions,/geolocation=\(\)/);
  assert.match(boundary.policy,/connect-src 'self'/);
  assert.doesNotMatch(boundary.mapScript(fs.readFileSync(path.join(__dirname,'../../mobility-ui.js'),'utf8')),/openstreetmap\.org/);
});
