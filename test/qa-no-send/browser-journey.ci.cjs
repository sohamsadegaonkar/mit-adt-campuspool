'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const https=require('node:https'), http=require('node:http'), crypto=require('node:crypto');
const {spawn}=require('node:child_process'), {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const app=process.cwd(), tmp=process.env.QA_SCRATCH;
const fixture=require('./postgres-fixture.cjs');
assert.ok(process.env.GITHUB_ACTIONS==='true'&&process.env.CP_FIXTURE_MODE==='postgres-no-send'&&tmp,'Disposable CI required');
const {chromium,devices}=require(path.join(app,'node_modules/playwright'));
const db='postgresql://postgres:ci-disposable-only@127.0.0.1:5432/campuspool_browser_ci';

const origin='https://127.0.0.1:4443', backend='http://127.0.0.1:4188';
const password=crypto.randomBytes(30).toString('hex');
const contacts=[
  {name:'Synthetic QA Driver',email:'qa-self-service-a@students.mituniversity.edu.in',phone:'9000000001', fixtureEmail:'qa-driver@campuspool.test',fixturePhone:'+12025550101'},
  {name:'Synthetic QA Passenger',email:'qa-self-service-b@students.mituniversity.edu.in',phone:'9000000002',fixtureEmail:'qa-passenger@campuspool.test',fixturePhone:'+12025550102'}
];
const env={
  PATH:process.env.PATH,HOME:tmp,NODE_ENV:'production',APP_ENV:'staging',
  AUTH_OTP_BACKEND:'postgres',RIDES_BACKEND:'postgres',ENABLE_CLUSTER:'false',
  PORT:'4188',OTP_DATABASE_URL:db,OTP_DB_SSL:'false',
  OTP_SECRET:crypto.randomBytes(40).toString('hex'),OTP_HMAC_KEY:crypto.randomBytes(40).toString('hex'),
  STAGING_BASIC_AUTH_PASSWORD:password,EMAIL_PROVIDER:'disabled',SMS_PROVIDER:'disabled',
  DATABASE_PATH:path.join(tmp,'empty.sqlite'),QA_REHEARSAL:'browser-no-send',GITHUB_ACTIONS:'true'
};
let child,proxy,browser,step='initialization';
let storage;
const enrolled=new Map(), deliveryTimes=[];
const proofCookie='cp_ci_private_inbox';
const now=()=>Math.floor(Date.now()/60000);
// Never store or expose a code in the runner's receipt list.
async function receiveDelivery(proc,m) {
  if (m?.kind!=='fixture-otp' || !Number.isSafeInteger(m.id)) return;
  let ok=false;
  try {
    const person=contacts.find(x=>m.channel==='email'?x.email===m.target:m.channel==='sms'&&x.phone===m.target);
    const owner=person&&enrolled.get(person.fixtureEmail);
    if (owner) {
      const destination=m.channel==='email'?person.fixtureEmail:person.fixturePhone;
      ok=await storage.use(c=>fixture.deliverBrowserOtp(c,owner.inbox,m.channel,destination,m.code,now()));
      if(ok)deliveryTimes.push({channel:m.channel,person:person.fixtureEmail,at:Date.now()});
    }
  } finally {
    if(proc.connected)proc.send({kind:'otp-result',id:m.id,ok},()=>{});
  }
}
function html(res,status,body,cookie) {
  res.writeHead(status,{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    ...(cookie?{'Set-Cookie':cookie}:{})
  });
  res.end(body);
}
async function inboxRoute(req,res) {
  if(req.method==='POST'&&req.url==='/__ci_inbox/redeem') {
    if(req.headers.origin!==origin)return html(res,403,'Forbidden');
    let b='';
    for await(const chunk of req){b+=chunk;if(b.length>512)return html(res,413,'Request too large');}
    let form;
    try{form=JSON.parse(b);}catch{return html(res,400,'Invalid request');}
    const o=await storage.use(c=>fixture.consume(c,form?.ticket,form?.kind,now()));
    if(!o)return html(res,403,'Forbidden');
    // Keep the proof out of the page and out of the response body.
    return html(res,200,'<a id="inbox" href="/__ci_inbox/'+o.inbox+'">Open test inbox</a>',
      proofCookie+'='+o.proof+'; Path=/__ci_inbox; Secure; HttpOnly; SameSite=Strict');
  }
  const match=req.method==='GET'&&/^\/__ci_inbox\/([A-Za-z0-9_-]{43})$/.exec(req.url);
  if(!match)return html(res,404,'Not found');
  const proof=(req.headers.cookie??'').split(/;\s*/).find(x=>x.startsWith(proofCookie+'='))?.slice(proofCookie.length+1);
  const rows=await storage.use(c=>fixture.read(c,match[1],proof,now()));
  if(!rows)return html(res,403,'Forbidden');
  const codes=rows.map(row=>{
    assert.ok(['email','sms'].includes(row.channel)&&/^\d{6}$/.test(row.payload));
    return '<p id="'+row.channel+'-otp">'+row.payload+'</p>';
  }).join('');
  return html(res,200,'<!doctype html><title>Isolated CampusPool test inbox</title><h1>Test inbox</h1>'+codes);
}
async function redeem(page,person,kind) {
  const prev=enrolled.get(person.fixtureEmail);
  const ticket=await storage.use(c=>kind==='enroll'
    ?fixture.reserve(c,{email:person.fixtureEmail,phone:person.fixturePhone},now())
    :fixture.issueRenewal(c,prev.owner,now()));
  assert.ok(ticket,'Fictional invite missing');
  const reply=await page.request.post(origin+'/__ci_inbox/redeem',{headers:{Origin:origin},data:{kind,ticket}});
  assert.equal(reply.status(),200,'Browser could not redeem its fixture invite');
  const m=/href="\/__ci_inbox\/([A-Za-z0-9_-]{43})"/.exec(await reply.text());
  assert.ok(m,'Inbox entry missing');
  const inbox=m[1], url='/__ci_inbox/'+inbox;
  if(prev)assert.ok(inbox===prev.inbox,'Renewal must retain the original inbox');
  const owner=await storage.use(async c=>(await c.query('SELECT id FROM owner WHERE inbox=$1',[inbox])).rows[0]?.id);
  assert.ok(owner,'Owner missing from disposable store');
  enrolled.set(person.fixtureEmail,{inbox,url,owner});
  return url;
}
async function fillFromInbox(page,person,channel,selector) {
  const tab=await page.context().newPage();
  try {
    const response=await tab.goto(origin+enrolled.get(person.fixtureEmail).url);
    assert.equal(response.status(),200,'Owner inbox unavailable');
    const value=await tab.locator('#'+channel+'-otp').textContent();
    assert.ok(/^\d{6}$/.test(value??''),'Owner inbox did not render a fictional code');
    await page.locator(selector).fill(value);
  } finally {await tab.close();}
}
async function inboxStatus(page,url,status) {
  const response=await page.request.get(origin+url);
  assert.equal(response.status(),status,'Private inbox browser access');
  if(status!==200)assert.ok(!/id="(?:email|sms)-otp"/.test(await response.text()),'Denied response exposed a code');
}

async function startApp() {
  child=spawn(process.execPath,['--require',path.join(__dirname,'browser-otp-preload.cjs'),'server.js'],{cwd:app,env,stdio:['ignore','ignore','ignore','ipc']});
  const proc=child;
  proc.on('message',m=>{receiveDelivery(proc,m).catch(()=>{ console.error('Isolated transport failed'); process.exitCode=1; });});
  const pid=child.pid;
  const until=Date.now()+25000;
  while(Date.now()<until) {
    if(child.exitCode!==null)throw Error('App did not start');
    if(await fetch(backend+'/healthz',{signal:AbortSignal.timeout(800)}).then(r=>r.ok).catch(()=>false))return pid;
    await sleep(200);
  }
  throw Error('App health check timed out');
}
function within(promise,ms,message) {
  let timer;
  const limit=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms);});
  return Promise.race([promise,limit]).finally(()=>clearTimeout(timer));
}
async function stopApp() {
  if(!child||child.exitCode!==null||child.signalCode)return;
  const done=once(child,'exit');
  child.kill('SIGKILL');
  await within(done,5000,'App process did not exit');
}
async function startHttpsFixture() {
  // Test-only connection to the app under test. It uses a randomly generated
  // fixture password, never hosted credentials. Application auth is unchanged.
  const basic='Basic '+Buffer.from('staging:'+password).toString('base64');
  proxy=https.createServer({
    key:fs.readFileSync(path.join(tmp,'key.pem')),cert:fs.readFileSync(path.join(tmp,'cert.pem'))
  },(req,res)=>{
    if(req.headers.host!=='127.0.0.1:4443'){res.writeHead(403);res.end();return;}
    if(req.url.startsWith('/__ci_inbox/')) {
      inboxRoute(req,res).catch(()=>html(res,500,'Fixture error'));
      return;
    }
    const up=http.request({host:'127.0.0.1',port:4188,path:req.url,method:req.method,
      headers:{...req.headers,authorization:basic}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
    up.on('error',()=>{res.writeHead(502);res.end();});
    req.pipe(up);
  });
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(4443,'127.0.0.1',resolve);});
}
async function session(options={}) {
  const context=await browser.newContext({...options,ignoreHTTPSErrors:true,serviceWorkers:'block'});
  context.setDefaultTimeout(12000);
  await context.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin===origin)return r.continue();
    if(url.origin==='https://unpkg.com'&&['/leaflet@1.9.4/dist/leaflet.css','/leaflet@1.9.4/dist/leaflet.js'].includes(url.pathname))
      return r.fulfill({path:path.join(app,'node_modules',url.pathname.replace('leaflet@1.9.4','leaflet')),headers:{'Access-Control-Allow-Origin':'*'}});
    return r.abort();
  });
  return context.newPage();
}
async function pageEntry(page) {
  const response=await page.goto(origin,{waitUntil:'domcontentloaded'});
  assert.equal(response.status(),200);
  assert.equal(response.headers()['www-authenticate'],undefined);
}
async function clickFor(page,selector,url,status,readBody=true) {
  const response=page.waitForResponse(r=>r.url()===origin+url&&r.request().method()==='POST',{timeout:12000});
  await page.locator(selector).click();
  const r=await response;
  assert.equal(r.status(),status,url+' received HTTP '+r.status()+', expected '+status);
  return readBody?within(r.json(),8000,'Timed out reading '+url):null;
}
async function read(page,url,status=200) {
  const r=await page.request.get(origin+url);
  assert.equal(r.status(),status,url.split('?')[0]);
  return status>=400?null:within(r.json(),8000,'Timed out reading '+url.split('?')[0]);
}
async function signup(page,person) {
  await pageEntry(page);
  await page.locator('#welcomeRegisterBtn').click();
  await page.locator('#inputStudentName').fill(person.name);
  await page.locator('#inputStudentEmail').fill(person.email);
  await page.locator('#inputStudentPhone').fill(person.phone);
  await clickFor(page,'#proceedToEmailOtpBtn','/api/auth/send-email-otp',200);
  await fillFromInbox(page,person,'email','#inputEmailOtp');
  await clickFor(page,'#verifyEmailOtpBtn','/api/auth/send-phone-otp',200);
  await fillFromInbox(page,person,'sms','#inputPhoneOtp');
  await clickFor(page,'#completeVerificationBtn','/api/auth/register',201);
  await page.locator('#headerLogoutBtn').waitFor({state:'visible'});
  const info=await read(page,'/api/auth/me');
  assert.ok(info.user.id&&info.user.email===person.email&&info.user.isVerified);
  const fixtureOwner=enrolled.get(person.fixtureEmail);
  const activated=await storage.use(c=>c.query("UPDATE owner SET state='active' WHERE id=$1 AND state='enrolled'",[fixtureOwner.owner]));
  assert.equal(activated.rowCount,1,'Fixture owner must activate after normal app signup');
  return info.user.id;
}
async function login(page,person,id) {
  await pageEntry(page);
  await read(page,'/api/auth/me',401);
  await page.locator('#welcomeExploreGuestBtn').click();
  await page.locator('#headerLoginBtn').click();
  await page.locator('#inputLoginIdentifier').fill(person.email);
  await clickFor(page,'#proceedToLoginOtpBtn','/api/auth/login-request',200);
  await fillFromInbox(page,person,'email','#inputEmailOtp');
  await clickFor(page,'#verifyEmailOtpBtn','/api/auth/verify-email-otp',200);
  await page.locator('#headerLogoutBtn').waitFor({state:'visible'});
  assert.ok((await read(page,'/api/auth/me')).user.id===id,'Stable identity differs');
}
(async()=>{
  storage=await fixture.boot();
  const pid=await startApp();
  const direct=await fetch(backend+'/');
  assert.equal(direct.status,401,'Existing upstream staging password gate must stay on');
  await startHttpsFixture();
  browser=await chromium.launch();
  const guest=await session(), driver=await session(), passenger=await session();
  step='guest isolation before signup';
  await pageEntry(guest);
  await read(guest,'/api/auth/me',401);
  await read(guest,'/api/rides',401);
  await read(guest,'/api/bookings',401);
  step='enroll two private inboxes';
  const driverInbox=await redeem(driver,contacts[0],'enroll');
  const passengerInbox=await redeem(passenger,contacts[1],'enroll');
  await inboxStatus(guest,driverInbox,403);
  await inboxStatus(driver,passengerInbox,403);
  await inboxStatus(passenger,driverInbox,403);
  await inboxStatus(driver,driverInbox,200);
  await inboxStatus(passenger,passengerInbox,200);
  step='driver signup';
  const a=await signup(driver,contacts[0]);
  step='passenger signup';
  const b=await signup(passenger,contacts[1]);
  assert.ok(a!==b);
  assert.equal(deliveryTimes.length,4);
  await inboxStatus(guest,driverInbox,403);
  await inboxStatus(driver,passengerInbox,403);
  await inboxStatus(passenger,driverInbox,403);
  console.log('PASS anonymous and cross-account inbox reads denied before and after fictional delivery');
  console.log('PASS two new distinct accounts through normal browser signup and both fake verification channels');
  step='offer a ride';
  await driver.locator('#tabOfferRide').click();
  await driver.locator('#offerVehicleModel').fill('Synthetic QA vehicle');
  await driver.locator('#offerDepartureTime').fill(new Date(Date.now()+86400000).toISOString());
  const offer=await clickFor(driver,'#offerRideForm button[type=submit]','/api/rides',201);
  const rideId=offer.ride.id;
  assert.match(rideId,/^ride_[a-f0-9-]+$/);
  step='book the seat';
  await passenger.reload({waitUntil:'domcontentloaded'});
  await passenger.locator('.book-seat-btn[data-ride-id="'+rideId+'"]').click();
  const booked=await clickFor(passenger,'#confirmBookingBtn','/api/bookings',201);
  const bookingId=booked.booking.bookingId;
  assert.ok(bookingId);
  assert.ok((await read(passenger,'/api/bookings')).bookings.some(x=>x.bookingId===bookingId));
  assert.equal((await read(driver,'/api/my-rides')).rides.find(x=>x.id===rideId)?.seatsLeft,0);
  await read(guest,'/api/rides',401);
  await read(guest,'/api/bookings',401);
  await read(driver,'/api/bookings?email='+encodeURIComponent(contacts[1].email),403);
  await read(passenger,'/api/my-rides?email='+encodeURIComponent(contacts[0].email),403);
  assert.deepEqual((await read(driver,'/api/bookings')).bookings.map(x=>x.bookingId),[bookingId]);
  console.log('PASS two-user offer and booking via UI; guests and nonowners denied private readback');
  step='sign out and restart with an active booking';
  await clickFor(passenger,'#headerLogoutBtn','/api/auth/logout',200,false);
  console.log('PASS sign-out HTTP response');
  step='verify original session was revoked';
  await passenger.locator('#headerLoginBtn').waitFor({state:'visible'});
  await read(passenger,'/api/auth/me',401);
  console.log('PASS original passenger session signed out');
  step='terminate the app';
  await stopApp();
  console.log('PASS original app process exited');
  step='restart app on retained database';
  const restartedPid=await startApp();
  console.log('PASS replacement app process is healthy');
  assert.ok(pid!==restartedPid,'App process must change');
  assert.equal((await read(driver,'/api/my-rides')).rides.find(x=>x.id===rideId)?.seatsLeft,0);
  const signUpSend=deliveryTimes.find(x=>x.person===contacts[1].fixtureEmail&&x.channel==='email');
  await sleep(Math.max(0,signUpSend.at+62000-Date.now()));
  step='fresh mobile-emulated sign-in and persisted booking';
  const phone=await session(devices['Pixel 7']);
  await inboxStatus(phone,passengerInbox,403);
  await redeem(phone,contacts[1],'renew');
  await inboxStatus(passenger,passengerInbox,403);
  await inboxStatus(phone,driverInbox,403);
  await inboxStatus(phone,passengerInbox,200);
  await login(phone,contacts[1],b);
  const reopened=(await read(phone,'/api/bookings')).bookings.find(x=>x.bookingId===bookingId);
  assert.ok(reopened,'The active booking must survive restart and login');
  await phone.locator('#tabMyRides').click();
  await phone.locator('.cancel-booking-btn[data-booking-id="'+bookingId+'"]').waitFor({state:'visible'});
  console.log('PASS independent mobile-emulated sign-in after real app restart; same account, active booking and reserved seat persisted');
  step='cancel and verify restored seat';
  phone.once('dialog',d=>d.accept());
  await clickFor(phone,'.cancel-booking-btn[data-booking-id="'+bookingId+'"]','/api/bookings/cancel',200,false);
  const post=(await read(phone,'/api/bookings')).bookings.find(x=>x.bookingId===bookingId);
  assert.ok(!post||String(post.status).toLowerCase()==='cancelled','Booking must be inactive after cancellation');
  assert.equal((await read(driver,'/api/my-rides')).rides.find(x=>x.id===rideId)?.seatsLeft,1);
  assert.equal((await read(phone,'/api/rides')).rides.find(x=>x.id===rideId)?.seatsLeft,1);
  assert.equal(deliveryTimes.length,5);
  console.log('PASS cancellation restored the seat for both users; five fake deliveries and no real messages');
  console.log('SCOPE: loopback test fixture only; unchanged hosted password prompt, no production data or physical-phone claim');
})().catch(e=>{
  // Never emit contact payloads, OTPs, cookies, or Playwright call logs.
  console.error('Rehearsal step failed: '+step+'; '+e.name);
  if(e.code==='ERR_ASSERTION' && typeof e.actual==='number' && typeof e.expected==='number') console.error('Observed '+e.actual+'; expected '+e.expected);
  process.exitCode=1;
}).finally(async()=>{
  if(browser)await within(browser.close(),8000,'Browser cleanup timed out').catch(()=>{process.exitCode=1;});
  if(proxy){proxy.closeAllConnections();proxy.close();}
  await stopApp();
});
