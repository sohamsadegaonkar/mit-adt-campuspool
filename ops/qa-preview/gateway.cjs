'use strict';
// Standalone synthetic QA gateway. Not used by server.js or the normal deploy.
const http=require('node:http'), https=require('node:https');
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const boundary=require('./boundary.cjs');
const upstream='https://127.0.0.1:4199';
const fixtureAuth='Basic '+Buffer.from('staging:synthetic-registration-browser-basic-not-live').toString('base64');
const hostedOrigin='https://campuspool-qa-synthetic.onrender.com';
const staticPaths=new Set(['/','/index.html','/campuspool.css','/registration-ui.js','/mobility-ui.js','/manifest.webmanifest','/campuspool-icon.svg','/favicon.ico']);
const reads=new Set(['/api/auth/me','/api/auth/registration-config','/api/rides','/api/bookings','/api/my-rides','/api/mobility/intent','/api/mobility/matches','/api/user/settlement-status']);
const auth=new Set(['registration-start','registration-contacts','registration-status','registration-recovery-request','registration-recovery-verify','send-email-otp','verify-email-otp','send-phone-otp','verify-phone-otp','register','login-request','logout']);
const writes=new Set(['/api/mobility/intents','/api/mobility/intents/cancel','/api/rides','/api/rides/cancel','/api/bookings','/api/bookings/cancel']);
const caseMs=45*60*1000, cap=96, contactsPerKind=5;
const testEmail=/^qa-[a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?@(students\.mituniversity\.edu\.in|mituniversity\.edu\.in)$/;
const testPhone=/^600000(?:0[1-9]|[1-9]\d)\d{2}$/;
function normalizeContact(kind,value){
  if(typeof value!=='string')return '';
  const s=value.trim();
  return kind==='email'?s.toLowerCase():s.replace(/^\+91(?=\d{10}$)/,'');
}
function reserveContacts(owners,c,payload){
  if(c.provisional)return {status:409,message:'An earlier test save is not confirmed. Check saved contacts by reopening New account. If it stays unresolved, use a fresh private window.'};
  const pair=[['email',testEmail],['phone',testPhone]].map(([kind,format])=>
    [kind,format,normalizeContact(kind,payload[kind])]);
  const additions=[];
  // Validate both records before reserving either. The global locks include
  // pending and confirmed values; only confirmed values may request a code.
  for(const [kind,format,value] of pair){
    if(matches(c,kind,value))continue;
    const label=kind==='email'?'email':'mobile number';
    if(!format.test(value))return {status:422,message:kind==='email'?
      'Use a made-up email beginning with qa- and choose a campus suffix.':
      'Use a fictional number between 6000000100 and 6000009999, or use the suggested number.'};
    if(owners[kind].has(value))return {status:422,message:'Choose a different test '+label+'.'};
    if(c.contacts[kind].size>=contactsPerKind)return {status:422,message:'This browser reached its test '+label+' limit. Use a fresh private window for another test.'};
    additions.push([kind,value]);
  }
  const reservation={email:pair[0][2],phone:pair[1][2],additions};
  for(const [kind,value] of additions)owners[kind].add(value);
  c.provisional=reservation;
  return {reservation};
}
function settleReservation(owners,c,confirmed){
  for(const [kind,value] of c.provisional.additions){
    if(confirmed)c.contacts[kind].add(value);
    else owners[kind].delete(value);
  }
  c.provisional=null;
}
function savedRegistration(got){
  if(![200,201].includes(got.status))return null;
  try{
    const body=JSON.parse(got.body.toString('utf8')), s=body?.registration;
    return body.success===true&&typeof s?.email==='string'&&typeof s.phone==='string'&&
      typeof s.emailVerified==='boolean'&&typeof s.phoneVerified==='boolean'?s:null;
  }catch{return null;}
}
function reconcileReservation(owners,c,route,got){
  const p=c.provisional;
  if(!p)return 'none';
  const saved=savedRegistration(got);
  if(saved&&saved.email===p.email&&saved.phone===p.phone){
    settleReservation(owners,c,true);return 'confirmed';
  }
  // Status readback may run before an uncertain write settles. A mismatch or
  // missing draft is not a rejection receipt; retain the reservation.
  if(route==='registration-status')return 'pending';
  // Known upstream client rejections are pre-write. A 200 from start with a
  // different authoritative draft is the documented no-write existing-draft branch.
  if([400,403,409,415,422,429].includes(got.status)||
     (route==='registration-start'&&got.status===200&&saved)){
    settleReservation(owners,c,false);return 'rejected';
  }
  return 'pending';
}
const pendingSave='The test save could not be confirmed. Reopen New account to check your saved contacts. If it is still unresolved, use a fresh private window.';
function loadConfig(env){
  if(env.CP_QA_TEST_ONLY!=='YES'||Object.keys(env).some(k=>/TWILIO|RESEND|BREVO|MSG91|SMTP|DATABASE_URL|PGHOST|PGPASSWORD|API_KEY|AUTH_TOKEN/i.test(k))) throw Error('Synthetic-only gateway environment required');
  const port=Number(env.CP_QA_PORT), bind=env.CP_QA_BIND, origin=new URL(env.CP_QA_ORIGIN);
  if(!Number.isInteger(port)||port<1024||port>65535||[4198,4199].includes(port)) throw Error('Invalid QA port');
  if(env.CP_QA_ORIGIN!==origin.origin||
    !((bind==='127.0.0.1'&&origin.origin==='http://127.0.0.1:'+port)||(bind==='0.0.0.0'&&origin.origin===hostedOrigin))) throw Error('Invalid QA origin');
  const directory=fs.realpathSync(env.CP_QA_CAPTURE_DIR), stat=fs.statSync(directory);
  if(!stat.isDirectory()||(stat.mode&0o077)!==0) throw Error('Private capture directory required');
  return {port,bind,origin,directory};
}
function matches(c,k,v){
  if(typeof v!=='string') return false;
  if(k==='email'||k==='phone'){
    const value=normalizeContact(k,v);
    return c.contacts?.[k]?.has(value)??value===c[k];
  }
  return matches(c,'email',v)||matches(c,'phone',v);
}
function allowed(c,a,b,u,reservation=null){
  if(u.searchParams.getAll('email').some(x=>!matches(c,'email',x))) return false;
  if((a==='registration-start'||a==='registration-contacts')&&reservation&&reservation===c.provisional){
    return !u.search&&normalizeContact('email',b.email)===reservation.email&&
      normalizeContact('phone',b.phone)===reservation.phone;
  }
  // The existing login UI calls this field "email" even when the person
  // entered their verified phone. Signup remains email-only at that route.
  const emailType=a==='verify-email-otp'&&b.isLoginFlow===true?'any':'email';
  for(const [k,type] of [['email',emailType],['phone','phone'],['identifier','any'],['target','any']]){
    if(Object.hasOwn(b,k)&&!matches(c,type,b[k])) return false;
  }
  if(a==='registration-start'||a==='registration-contacts') return matches(c,'email',b.email)&&matches(c,'phone',b.phone);
  if(['send-email-otp','verify-email-otp'].includes(a)) return matches(c,emailType,b.email);
  if(['send-phone-otp','verify-phone-otp'].includes(a)) return matches(c,'phone',b.phone);
  if(a?.startsWith('registration-recovery-')) return ['email','sms'].includes(b.channel)&&matches(c,b.channel==='email'?'email':'phone',b.target);
  if(a==='login-request') return matches(c,'any',b.identifier??b.email??b.phone);
  return true;
}
function capture(a,b,c){
  if(a==='send-email-otp') return [['email',normalizeContact('email',b.email),'email']];
  if(a==='login-request'){
    const value=b.identifier??b.email??b.phone;
    return matches(c,'email',value)?[['email',normalizeContact('email',value),'login']]:
      [...c.contacts.email].map(email=>['email',email,'login']);
  }
  if(a==='send-phone-otp') return [['sms',normalizeContact('phone',b.phone),'sms']];
  if(a==='registration-recovery-request') return b.channel==='email'?
    [['email',normalizeContact('email',b.target),'recovery']]:
    [['sms',normalizeContact('phone',b.target),'recovery']];
  return [];
}
function purge(filename){
  try{fs.unlinkSync(filename);}catch(e){if(e.code!=='ENOENT')throw e;}
}
function readCode(filename){
  try{
    const stat=fs.lstatSync(filename);
    if(!stat.isFile()||stat.size!==6||(stat.mode&0o077)!==0) return null;
    const code=fs.readFileSync(filename,'utf8');
    return /^\d{6}$/.test(code)?code:null;
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function storeCookies(jar,header=[]){
  for(const s of header){
    const [pair,...attrs]=s.split(';');
    const i=pair.indexOf('=');
    const k=pair.slice(0,i),v=pair.slice(i+1);
    if(i<1||!/^[A-Za-z0-9_-]{1,70}$/.test(k)||!/^[A-Za-z0-9._~-]{0,1024}$/.test(v)) continue;
    if(!v||attrs.some(x=>/^\s*max-age=0\s*$/i.test(x)))jar.delete(k);
    else if(jar.size<8||jar.has(k))jar.set(k,v);
  }
}
async function drain(stream,max){
  let length=0; const chunks=[];
  for await(const chunk of stream){length+=chunk.length;if(length>max)throw Error('QA request size limit');chunks.push(chunk);}
  return Buffer.concat(chunks,length);
}
function reply(res,status,body){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));
}
// This is a presentation boundary, not a limiter. Preserve the upstream HTTP
// status/header and the only lockout enum the ordinary form understands.
function authCooldown(body,header){
  let original;
  try{original=JSON.parse(body.toString('utf8'));}catch{}
  const wait=[header,original?.retryAfter].map(Number).find(n=>Number.isInteger(n)&&n>0&&n<=86400);
  const message=wait?'Please wait '+wait+' seconds and try again.':'Please wait a moment and try again.';
  return {error:original?.error==='OTP_LOCKED'?'OTP_LOCKED':'RATE_LIMITED',message,...(wait?{retryAfter:wait}:{})};
}
function forward(url,method,body,h,jar,ca){
  return new Promise((resolve,reject)=>{
    const headers={host:'127.0.0.1:4199',authorization:fixtureAuth,'accept-encoding':'identity',
      cookie:[...jar].map(([k,v])=>k+'='+v).join('; ')};
    if(method==='POST'){
      Object.assign(headers,{'content-type':'application/json','content-length':body.length,origin:upstream,referer:upstream+'/','sec-fetch-site':'same-origin'});
      for(const k of ['x-registration-request','x-csrf-token','idempotency-key']) if(typeof h[k]==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(h[k]))headers[k]=h[k];
    }
    const r=https.request({hostname:'127.0.0.1',port:4199,path:url.pathname+url.search,method,headers,ca,agent:false,timeout:9000},
      async x=>{
        // Headers can arrive even if a committed save's body is interrupted.
        // Keep its resume cookie so ordinary status readback can reconcile.
        storeCookies(jar,x.headers['set-cookie']);
        try{resolve({status:x.statusCode,headers:x.headers,body:await drain(x,3*1024*1024)});}catch(e){reject(e);}
      });
    r.on('timeout',()=>r.destroy(Error('Fixture timeout')));r.on('error',reject);r.end(body);
  });
}
function start(cfg){
  const ca=fs.readFileSync(path.join(cfg.directory,'tls.crt'));
  const script=fs.readFileSync(path.join(__dirname,'browser.js'));
  const assetRoot=path.join(__dirname,'assets');
  // An asset miss is a startup error, never a fallback to a live tile provider.
  for(const filename of ['leaflet/leaflet.js','leaflet/leaflet.css','tile.png','pune/protomaps-leaflet.js']) fs.accessSync(path.join(assetRoot,filename),fs.constants.R_OK);
  const mapScript=fs.readFileSync(path.join(__dirname,'pune-map.js'));
  const addressScript=fs.readFileSync(path.join(__dirname,'pune-address.js'));
  const mapNotice=fs.readFileSync(path.join(__dirname,'pune-map-notice.txt'));
  const archive=path.join(assetRoot,'pune','pune.pmtiles');
  const size=fs.statSync(archive).size;
  const archiveTag='"pune-20261206-ad54a04c"';
  if(size<1000000||size>30*1024*1024)throw Error('Pinned Pune map archive is missing');
  function serveArchive(req,res){
    const range=boundary.archiveRange(req.headers.range,size);
    if(req.headers['if-match']&&req.headers['if-match']!==archiveTag){
      return reply(res,412,{error:'Map snapshot changed. Reload the preview.'});
    }
    if(!range){
      res.setHeader('Content-Range','bytes */'+size);
      return reply(res,416,{error:'Use a bounded byte range for the Pune snapshot.'});
    }
    const {start,end}=range;
    res.writeHead(206,{
      'Content-Type':'application/octet-stream','Accept-Ranges':'bytes',
      'Content-Range':'bytes '+start+'-'+end+'/'+size,'Content-Length':end-start+1,
      ETag:archiveTag,'Cache-Control':'public, max-age=3600',
    });
    const input=fs.createReadStream(archive,{start,end});
    input.on('error',()=>res.destroy());
    res.on('close',()=>input.destroy());
    input.pipe(res);
  }
  const cases=new Map(), owners={email:new Set(),phone:new Set()};let issued=0;
  const secure=cfg.origin.protocol==='https:', cookie=secure?'__Host-cp_qa_case':'cp_qa_case';
  function getCase(req,res,create){
    const id=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1);
    const current=id&&/^[a-f0-9]{48}$/.test(id)?cases.get(id):null;
    if(current?.expires>Date.now()) return current;
    if(!create||issued>=cap)return null;
    for(const [key,v] of cases)if(v.expires<=Date.now())cases.delete(key);
    const key=crypto.randomBytes(24).toString('hex');
    const c={email:'campuspoolqa-'+key.slice(0,18)+'@students.mituniversity.edu.in',
      phone:'600000'+String(++issued).padStart(4,'0'),expires:Date.now()+caseMs,jar:new Map(),busy:false};
    c.contacts={email:new Set([c.email]),phone:new Set([c.phone])};
    owners.email.add(c.email);owners.phone.add(c.phone);
    cases.set(key,c);
    res.setHeader('Set-Cookie',cookie+'='+key+'; Path=/; Max-Age=2700; HttpOnly; SameSite=Strict'+(secure?'; Secure':''));
    return c;
  }
  const server=http.createServer(async(req,res)=>{
    for(const [k,v] of [['Cache-Control','no-store, private'],['X-Robots-Tag','noindex, nofollow'],['Referrer-Policy','no-referrer'],['X-Content-Type-Options','nosniff'],['X-Frame-Options','DENY'],['Content-Security-Policy',boundary.policy],['Permissions-Policy',boundary.permissions],['X-DNS-Prefetch-Control','off']])res.setHeader(k,v);
    const m=req.method;
    if(req.headers.host!==cfg.origin.host||!req.url?.startsWith('/')||req.url.startsWith('//')||req.url.includes('\\'))return reply(res,400,{error:'Invalid QA host'});
    if(m!=='GET'&&m!=='POST')return reply(res,405,{error:'Not supported in QA'});
    const u=new URL(req.url,cfg.origin);
    if(u.origin!==cfg.origin.origin||u.search.length>1200)return reply(res,400,{error:'Invalid QA URL'});
    if(m==='POST'&&(req.headers.origin!==cfg.origin.origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')))return reply(res,403,{error:'Use the QA browser tab'});
    let c,locked=false,captureFiles=[],field,reservation=null;
    try{
      if(m==='GET'&&u.pathname==='/healthz'){
        const response=await forward(u,'GET',Buffer.alloc(0),{},new Map(),ca);
        return reply(res,response.status===200?200:503,{qa:response.status===200,syntheticOnly:true});
      }
      if(m==='GET'&&u.pathname==='/__qa/browser.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(script);}
      if(m==='GET'&&u.pathname==='/__qa/pune-map.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(mapScript);}
      if(m==='GET'&&u.pathname==='/__qa/pune-address.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(addressScript);}
      if(m==='GET'&&u.pathname==='/__qa/pune-map-notice.txt'){res.setHeader('Content-Type','text/plain; charset=utf-8');return res.end(mapNotice);}
      if(m==='GET'&&u.pathname==='/__qa/pune.pmtiles')return serveArchive(req,res);
      const asset=m==='GET'?boundary.assetFor(u.pathname):null;
      if(asset){res.setHeader('Content-Type',asset[1]);return res.end(fs.readFileSync(path.join(assetRoot,asset[0])));}
      const a=u.pathname.startsWith('/api/auth/')?u.pathname.slice('/api/auth/'.length):null;
      const reset=m==='POST'&&u.pathname==='/__qa/forget-app-session';
      const entry=m==='GET'&&(u.pathname==='/'||u.pathname==='/index.html');
      const read=staticPaths.has(u.pathname)||reads.has(u.pathname)||u.pathname==='/__qa/identity';
      if(m==='GET'?!read:!(auth.has(a)||writes.has(u.pathname)||reset))return reply(res,404,{error:'Not a QA route'});
      c=getCase(req,res,entry);
      if(!c)return reply(res,409,{error:'Test case unavailable',message:'Reload the QA page to start a fresh fictional test.'});
      if(m==='GET'&&u.pathname==='/__qa/identity')return reply(res,200,{email:c.email,phone:c.phone});
      let body=Buffer.alloc(0), payload={};
      if(m==='POST'){
        if(c.busy)return reply(res,409,{error:'Wait for the previous QA step'});
        c.busy=true;locked=true;
        if(reset){c.jar.clear();return reply(res,200,{forgotAppSession:true});}
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return reply(res,415,{error:'Expected JSON'});
        body=await drain(req,16*1024);
        try{payload=body.length?JSON.parse(body):{};}catch{return reply(res,400,{error:'Invalid JSON'});}
        if(!payload||Array.isArray(payload)||typeof payload!=='object')return reply(res,400,{error:'Invalid JSON object'});
      }
      if(m==='POST'&&(a==='registration-start'||a==='registration-contacts')){
        if(u.search||Object.keys(payload).length!==2||!Object.hasOwn(payload,'email')||!Object.hasOwn(payload,'phone'))
          return reply(res,400,{error:'TEST_CONTACT_INVALID',message:'Enter a test email and mobile number.'});
        const proposed=reserveContacts(owners,c,payload);
        if(!proposed.reservation)return reply(res,proposed.status,{error:'TEST_CONTACT_INVALID',message:proposed.message});
        reservation=proposed.reservation;
      }
      if(!allowed(c,m==='POST'?a:null,payload,u,reservation)){
        if(reservation)settleReservation(owners,c,false);
        return reply(res,403,{error:'Fictional contact required',message:'Use a test contact saved in this browser. To use different details, save them in New account first.'});
      }
      const mocks=m==='POST'?capture(a,payload,c):[];
      captureFiles=mocks.map(([channel,target])=>path.join(cfg.directory,crypto.createHash('sha256').update(channel+':'+target).digest('hex')));
      field=mocks[0]?.[2];
      for(const filename of captureFiles)purge(filename);
      const got=await forward(u,m,body,req.headers,c.jar,ca);
      if(got.status===401&&got.headers['www-authenticate']){
        if(reservation)settleReservation(owners,c,false);
        return reply(res,502,{error:'Private QA fixture not available'});
      }
      if(reservation&&reconcileReservation(owners,c,a,got)==='pending')
        return reply(res,503,{error:'TEST_SAVE_PENDING',message:pendingSave});
      if(m==='POST'&&a==='registration-status'&&c.provisional)
        reconcileReservation(owners,c,a,got);
      if(captureFiles.length&&got.status>=200&&got.status<300){
        const codes=captureFiles.map(readCode).filter(Boolean);
        if(codes.length===1){res.setHeader('X-CampusPool-QA-Code',codes[0]);res.setHeader('X-CampusPool-QA-Field',field);}
      }
      for(const name of ['content-type','retry-after'])if(got.headers[name])res.setHeader(name,got.headers[name]);
      if(m==='POST'&&auth.has(a)&&got.status===429)
        return reply(res,429,authCooldown(got.body,got.headers['retry-after']));
      res.statusCode=got.status;
      if(entry&&got.status===200&&got.headers['content-type']?.includes('text/html')){
        return res.end(boundary.html(got.body.toString('utf8')));
      }
      if(m==='GET'&&u.pathname==='/mobility-ui.js'&&got.status===200)return res.end(boundary.mapScript(got.body.toString('utf8')));
      res.end(got.body);
    }catch{
      if(!res.headersSent){
        if(reservation&&c?.provisional===reservation)reply(res,503,{error:'TEST_SAVE_PENDING',message:pendingSave});
        else reply(res,502,{error:'QA fixture could not complete this request'});
      }else res.end();
    }finally{
      for(const filename of captureFiles){try{purge(filename);}catch{}}
      if(locked)c.busy=false;
    }
  });
  server.requestTimeout=12000;server.headersTimeout=10000;server.maxConnections=90;
  server.listen(cfg.port,cfg.bind);
  return server;
}
if(require.main===module)start(loadConfig(process.env));
module.exports={loadConfig,allowed,storeCookies,authCooldown,start,reserveContacts,reconcileReservation};
