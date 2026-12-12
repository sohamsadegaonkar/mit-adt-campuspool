'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { html, mapScript, policy, permissions, assetFor, archiveRange } = require('../ops/qa-preview/boundary.cjs');

const root = process.env.CP_QA_SOURCE_DIR || path.resolve(__dirname, '..');
const assets = process.env.CP_QA_PUNE_ASSETS || path.join(root, 'ops/qa-preview/assets/pune');
const localLeaflet = path.join(root, 'ops/qa-preview/assets');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const fixtureUser = {
  name: 'Fictional QA Driver', email: 'driver@example.invalid', phone: '6000000001',
  dept: 'QA fixture', isVerified: true,
};
const fixtureRider = {
  ...fixtureUser, name: 'Fictional QA Rider', email: 'rider@example.invalid', phone: '6000000002',
};
const servedFiles = new Map([
  ['/', [html(read('index.html')), 'text/html']],
  ['/campuspool.css', [read('campuspool.css'), 'text/css']],
  ['/registration-ui.js', [read('registration-ui.js'), 'text/javascript']],
  ['/mobility-ui.js', [mapScript(read('mobility-ui.js')), 'text/javascript']],
  ...['browser.js', 'pune-address.js', 'pune-map.js'].map(name => [
    '/__qa/' + name, [read('ops/qa-preview/' + name), 'text/javascript'],
  ]),
]);
let server, browser, origin, tiles, posted = [], rides = [], canceled = [], bookings = [];
function write(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Security-Policy': policy,
    'Permissions-Policy': permissions, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}
const json = (res, body, status = 200) => write(res, status, 'application/json', JSON.stringify(body));
before(async () => {
  tiles = fs.readFileSync(path.join(assets, 'pune.pmtiles'));
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      const { pathname } = url;
      const user = req.headers.cookie?.includes('fixture=rider') ? fixtureRider : fixtureUser;
      if (servedFiles.has(pathname)) {
        const [body,type]=servedFiles.get(pathname);
        return write(res, 200, type, body);
      }
      if (pathname === '/__qa/pune.pmtiles') {
        const r = archiveRange(req.headers.range, tiles.length);
        if (!r) return write(res, 416, 'text/plain', '');
        return write(res, 206, 'application/octet-stream', tiles.subarray(r.start, r.end + 1), {
          'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${r.start}-${r.end}/${tiles.length}`,
        });
      }
      const asset = assetFor(pathname);
      if (asset) {
        const [file,type] = asset;
        const location = file.startsWith('pune/') ? path.join(assets, file.slice(5)) : path.join(localLeaflet, file);
        return write(res, 200, type, fs.readFileSync(location));
      }
      if (pathname === '/api/auth/me') return json(res, { user, csrfToken:'0'.repeat(64) });
      if (pathname === '/api/auth/registration-config') return json(res, { enabled: false });
      if (pathname === '/api/rides' && req.method === 'GET') return json(res, { rides });
      if (pathname === '/api/my-rides') return json(res, { rides: rides.filter(ride => ride.driverEmail === user.email) });
      if (pathname === '/api/bookings' && req.method === 'GET') return json(res, { bookings: bookings.filter(b => b.passengerEmail === user.email) });
      if (pathname === '/api/user/settlement-status') return json(res, { driverCommission:{ settled:0 } });
      if (pathname === '/api/mobility/config') return json(res, { enabled: false });
      if (req.method === 'POST') {
        let raw='';
        for await (const chunk of req) raw += chunk;
        const data=JSON.parse(raw);
        if (pathname === '/api/rides') {
          posted.push(data);
          const ride={ ...data, id:'ride_fixture_'+posted.length };
          rides.push(ride);
          return json(res,{ success:true, ride },201);
        }
        if (pathname === '/api/bookings') {
          const ride=rides.find(item=>item.id===data.rideId);
          if (!ride || ride.seatsLeft<1 || user.email===ride.driverEmail) return json(res,{},409);
          const booking={...ride, passengerName:user.name, passengerEmail:user.email,
            bookingId:'booking_fixture_'+(bookings.length+1), paymentStatus:'pending'};
          ride.seatsLeft--;
          bookings.push(booking);
          return json(res,{booking},201);
        }
        if (pathname === '/api/rides/cancel') {
          canceled.push(data.rideId);
          rides=rides.filter(ride=>ride.id!==data.rideId);
          return json(res,{ success:true });
        }
        return json(res, {error:'Unexpected fixture write'},405);
      }
      return json(res, {});
    } catch (error) { return json(res, { error: error.message }, 500); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({headless:true, executablePath:process.env.CP_QA_CHROMIUM,
    args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-pings']});
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
});

async function withPage(options, run) {
  const { mobile=false, actor='driver' } = options;
  const context=await browser.newContext({ timezoneId:'Asia/Kolkata',
    viewport:mobile ? {width:390,height:844} : {width:1370,height:900},
    isMobile:mobile, hasTouch:mobile, reducedMotion:mobile?'reduce':'no-preference' });
  const off=[], errors=[];
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin===origin) return route.continue();
    off.push(route.request().url()); return route.abort();
  });
  await context.addCookies([{name:'fixture', value:actor, url:origin}]);
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => typeof appState !== 'undefined' && !!appState.currentUser?.isVerified);
    await run(page);
    assert.deepEqual(errors,[]);
    assert.deepEqual(off,[]);
  } finally { await context.close(); }
}

test('offer: invalid and blank estimates never generate suggestions or override a seat price', async () => {
  await withPage({}, async page => {
    const node=id=>page.locator('#'+id);
    await node('tabOfferRide').click();
    await node('offerStudentFare').fill('104');
    const benchmark=node('offerUberBenchmark');
    const chips=page.locator('.preset-discount-btn');
    for (const value of ['-50','0','','not a number','12.999','10001']) {
      await benchmark.fill(value);
      assert.deepEqual(await chips.locator('.chip-price').allTextContents(),['—','—','—'],value);
      assert.equal(await page.locator('.preset-discount-btn:disabled').count(),3,value);
      assert.equal(await benchmark.getAttribute('aria-invalid'),value ? 'true' : null);
      assert.equal(await node('priceComparisonPill').isVisible(),false,value);
      assert.equal(await node('offerUseEstimate').isVisible(),false,value);
      assert.equal(await node('offerStudentFare').inputValue(),'104',value);
      assert.deepEqual(await page.locator('#previewStudentFare,#previewDriverCut,#previewAppCut').allTextContents(),['₹104','₹94','₹10']);
    }
    await benchmark.fill('200.50');
    assert.deepEqual(await chips.locator('.chip-price').allTextContents(),['₹100','₹130','₹150']);
    assert.match(await node('priceAdvisoryText').textContent(),/₹96\.5 below estimate/);
    await chips.nth(1).click();
    assert.equal(await node('offerStudentFare').inputValue(),'130');
    await benchmark.fill('2');
    assert.equal(await page.locator('.preset-discount-btn:disabled').count(),3,'no invalid below-floor seat suggestion');
    await node('offerStudentFare').fill('250');
    await benchmark.fill('200');
    await node('offerUseEstimate').click();
    assert.equal(await node('offerStudentFare').inputValue(),'200');
    assert.equal(await node('offerUseEstimate').isVisible(),false);
  });
});

test('the chosen fare posts without an estimate; no ₹0 comparison is shown; cancel dismiss/accept differ', async () => {
  posted=[]; rides=[]; canceled=[]; bookings=[];
  await withPage({}, async page => {
    const node=id=>page.locator('#'+id);
    await node('tabOfferRide').click();
    await node('offerPickupGate').fill('World Peace Dome');
    await node('offerDestination').fill('Pune Railway Station');
    await node('offerVehicleModel').fill('Fictional practice scooter');
    const future=new Date(Date.now()+7200000);
    const day=new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeZone:'Asia/Kolkata'}).format(future);
    const time=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'}).format(future);
    await node('offerDepartureTime').fill(day+'T'+time);
    await node('offerStudentFare').fill('104');
    await node('offerUberBenchmark').fill('-50');
    const submit=page.locator('#offerRideForm button[type=submit]');
    const [saved]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/api/rides'&&r.request().method()==='POST'),submit.click()]);
    assert.equal(saved.status(),201);
    assert.deepEqual(posted.map(r=>[r.studentFare,r.driverPayout,r.uberBenchmark]),[[104,94,0]]);
    await node('tabFindRides').click();
    await page.locator('.ride-card').waitFor({state:'visible'});
    assert.match(await page.locator('.ride-card').textContent(),/₹104/);
    assert.doesNotMatch(await page.locator('.ride-card').textContent(),/Estimate:|Uber:|Save ₹/);
    await withPage({ actor:'rider' }, async other => {
      await other.locator('.book-seat-btn').click();
      const booking=other.locator('#bookingModal');
      await booking.waitFor({state:'visible'});
      assert.match(await booking.textContent(),/₹104/);
      assert.doesNotMatch(await booking.textContent(),/Comparison estimate:/);
      const [reserved]=await Promise.all([other.waitForResponse(r=>r.url()===origin+'/api/bookings'&&r.request().method()==='POST'),
        other.locator('#confirmBookingBtn').click()]);
      assert.equal(reserved.status(),201);
      await booking.waitFor({state:'hidden'});
      assert.equal(bookings[0].passengerEmail,fixtureRider.email);
      assert.equal(bookings[0].studentFare,104);
      assert.equal(rides[0].seatsLeft,0);
    });
    await node('tabMyRides').click();
    await node('toggleDriverSubTab').click();
    const cancel=page.locator('.cancel-ride-btn');
    page.once('dialog', dialog=>dialog.dismiss());
    await cancel.click();
    assert.deepEqual(canceled,[]);
    assert.equal(await cancel.isVisible(),true);
    page.once('dialog', dialog=>dialog.accept());
    const [response]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/api/rides/cancel'),cancel.click()]);
    assert.equal(response.status(),200);
    await cancel.waitFor({state:'hidden'});
    assert.deepEqual(canceled,['ride_fixture_1']);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => !!appState.currentUser?.isVerified);
    await node('tabMyRides').click();
    await node('toggleDriverSubTab').click();
    assert.equal(await cancel.count(),0);
  });
});

for(const mobile of [false,true]){
  test(`campus map: switches real Leaflet centers with ${mobile?'mobile tap/reduced motion':'desktop clicks/motion'}`, async () => {
    await withPage({mobile}, async page => {
      await page.locator('#tabCampusMap').click();
      await page.locator('#campusLeafletMap').waitFor({state:'visible'});
      await page.waitForFunction(() => campusLeafletMapInstance?.getSize().x > 0);
      for(const [key,lat,lng,zoom] of [
        ['station',18.5289,73.8744,16],['hadapsar',18.5089,73.9260,16],
        ['swargate',18.5018,73.8636,16],['campus',18.4905,74.0255,15],
      ]){
        const control=page.locator(`[data-campus-place="${key}"]`);
        if(mobile) await control.tap(); else await control.click();
        await page.waitForFunction(([lat,lng,zoom])=>{
          const m=campusLeafletMapInstance,c=m.getCenter();
          return Math.abs(c.lat-lat)<0.0001&&Math.abs(c.lng-lng)<0.0001&&m.getZoom()===zoom;
        },[lat,lng,zoom]);
        assert.equal(await control.getAttribute('aria-pressed'),'true');
        assert.equal(await page.locator('.map-preset-btn[aria-pressed="true"]').count(),1);
      }
      assert.equal(await page.locator('#campusGoogleMapsIframe').count(),0);
      for(const gate of [1,2,3,4]){
        const control=page.locator(`.gate-focus-btn[data-gate="${gate}"]`);
        if (mobile) await control.tap(); else await control.click();
        await page.waitForFunction(g=>{
          const m=campusLeafletMapInstance,c=m.getCenter();
          const [lat,lng]=CAMPUS_COORDS['gate'+g].coords;
          return Math.abs(c.lat-lat)<0.0001&&Math.abs(c.lng-lng)<0.0001&&m.getZoom()===17;
        },gate);
        assert.equal(await page.locator('.map-preset-btn[aria-pressed="true"]').count(),0);
      }
      await page.locator('#tabFindRides').click();
      await page.locator('#tabCampusMap').click();
      assert.equal(await page.locator('#campusLeafletMap .leaflet-map-pane').count(),1);
      if(mobile) await page.locator('[data-campus-place="station"]').tap();
      else await page.locator('[data-campus-place="station"]').press('Enter');
      await page.waitForFunction(() => Math.abs(campusLeafletMapInstance.getCenter().lng-73.8744)<0.0001);
    });
  });
}
