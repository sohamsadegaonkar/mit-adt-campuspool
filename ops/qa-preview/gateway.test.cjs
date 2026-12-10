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
test('only pinned same-origin renderer assets are served; synthetic tiles are gone',()=>{
  assert.deepEqual(boundary.assetFor('/__qa/assets/leaflet/leaflet.js'),['leaflet/leaflet.js','text/javascript; charset=utf-8']);
  assert.deepEqual(boundary.assetFor('/__qa/assets/pune/protomaps-leaflet.js'),['pune/protomaps-leaflet.js','text/javascript; charset=utf-8']);
  assert.equal(boundary.assetFor('/__qa/tiles/11/1440/910.png'),null);
  for(const p of ['/__qa/tiles/20/1/1.png','/__qa/tiles/3/8/1.png','/__qa/tiles/3/-1/1.png',
    '/__qa/assets/leaflet/%2e%2e/launch.sh','/__qa/assets/leaflet/subdir/leaflet.js'])assert.equal(boundary.assetFor(p),null);
});
test('only one bounded range of the immutable Pune PMTiles is accepted',()=>{
  const bytes=20500760;
  assert.deepEqual(boundary.archiveRange('bytes=0-16383',bytes),{start:0,end:16383});
  assert.deepEqual(boundary.archiveRange('bytes=20500740-20500839',bytes),{start:20500740,end:20500759});
  for(const r of [undefined,'bytes=0-','bytes=-32','bytes=0-1,4-6','bytes=1-0','bytes=0-3000000','bytes=20500800-20500801'])
    assert.equal(boundary.archiveRange(r,bytes),null);
});
test('QA markup uses local Leaflet and Pune maps without remote resources or geolocation',()=>{
  const html=boundary.html(fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8'));
  assert.match(html,/src="\/__qa\/assets\/leaflet\/leaflet\.js"/);
  assert.match(html,/href="\/__qa\/assets\/leaflet\/leaflet\.css"/);
  assert.match(html,/src="\/__qa\/assets\/pune\/protomaps-leaflet\.js"/);
  assert.match(html,/CampusPoolQAPune\.overview\(campusLeafletMapInstance\)/);
  assert.match(html,/id="mobilitySelectedPlace"/);
  assert.match(html,/id="mobilitySaveStatus"/);
  assert.match(html,/CampusPoolQAPune\.atlas\(\)/);
  assert.equal((html.match(/Use a 1-hour window/g)||[]).length,1);
  assert.doesNotMatch(html,/data-mobility-direction=/);
  assert.doesNotMatch(html,/cdn\.tailwindcss\.com|unpkg\.com|maps\.google\.com\/maps\?q=|api\.qrserver\.com|cartocdn\.com|navigator\.geolocation|tile\.openstreetmap\.org|www\.google\.com\/maps\/dir\//);
  assert.match(boundary.permissions,/geolocation=\(\)/);
  assert.match(boundary.policy,/connect-src 'self'/);
  const picker=boundary.mapScript(fs.readFileSync(path.join(__dirname,'../../mobility-ui.js'),'utf8'));
  assert.match(picker,/CampusPoolQAPune\.atlas\(\)/);
  assert.match(picker,/state\.pending===selected/);
  assert.doesNotMatch(picker,/openstreetmap\.org|synthetic grid|Pin preview selected/);
});

test('reversed or stale dates produce specific messages, and a real midnight window saves',()=>{
  const context={module:{exports:{}}};
  require('node:vm').runInNewContext(boundary.mapScript(fs.readFileSync(path.join(__dirname,'../../mobility-ui.js'),'utf8')),context);
  const build=context.module.exports.buildIntentPayload;
  const fields={pickupLat:18.5289,pickupLon:73.8744,dropoffLat:18.4905,dropoffLon:74.0255,earliest:'2026-12-09T23:26:00+05:30'};
  const now=Date.parse('2026-12-09T23:25:00+05:30');
  assert.throws(()=>build({...fields,latest:'2026-12-09T00:30:00+05:30'},now),/next date/);
  assert.throws(()=>build({...fields,latest:''},now),/both departure times/);
  assert.throws(()=>build({...fields,earliest:'2026-12-08T23:26:00+05:30',latest:'2026-12-09T00:30:00+05:30'},now),/has passed/);
  const saved=build({...fields,latest:'2026-12-10T00:30:00+05:30'},now);
  assert.equal(Date.parse(saved.latestDeparture)-Date.parse(saved.earliestDeparture),64*60*1000);
});
