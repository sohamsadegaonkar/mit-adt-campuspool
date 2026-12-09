'use strict';
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const https=require('node:https');
const {spawn,execFileSync}=require('node:child_process');
const {Pool}=require('pg');
const crypto=require('node:crypto');
const db=new URL(process.env.OTP_DATABASE_URL||'http://invalid');
if(process.env.QA_DISPOSABLE_REGISTRATION!=='YES'||db.hostname!=='127.0.0.1'||
   db.pathname!=='/campuspool_registration_browser_test'||
   !process.env.REGISTRATION_FIXTURE_DIR)
  throw Error('Registration browser tests require disposable loopback database');
const dir=process.env.REGISTRATION_FIXTURE_DIR;
const origin='https://127.0.0.1:4199',upstream=4198;
// The standalone synthetic QA preview also exercises the map backed by this
// same freshly initialized loopback PostGIS database. Normal e2e stays scoped.
const syntheticMobility=process.env.QA_SYNTHETIC_MOBILITY_TEST==='YES';
(async()=>{
  const pool=new Pool({connectionString:db.href});
  const runtimePassword=crypto.randomBytes(32).toString('hex');
  const runtimeUrl=new URL(db.href);
  runtimeUrl.username='campuspool_staging_app';runtimeUrl.password=runtimePassword;
  try{
    const migrations=path.join(__dirname,'..','stage1-otp','migrations');
    const files=fs.readdirSync(migrations).filter(file=>/^\d{3}_.+\.sql$/.test(file)).sort();
    if(files.map(file=>Number(file.slice(0,3))).join(',')!==Array.from({length:15},(_,i)=>i+1).join(','))
      throw Error('Expected the exact 001–015 disposable registration chain');
    for(const filename of files)
      await pool.query(fs.readFileSync(path.join(migrations,filename),'utf8'));
    // Disposable cluster only: use the same restricted runtime role as staging.
    await pool.query("ALTER ROLE campuspool_staging_app LOGIN PASSWORD '"+runtimePassword+"'");
    const {rows}=await pool.query("SELECT rolsuper,rolbypassrls,rolcreaterole FROM pg_roles WHERE rolname='campuspool_staging_app'");
    if(rows.length!==1||rows[0].rolsuper||rows[0].rolbypassrls||rows[0].rolcreaterole)
      throw Error('Browser runtime must not be a privileged database role');
  }finally{await pool.end();}
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const key=path.join(dir,'tls.key'),cert=path.join(dir,'tls.crt');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
    '-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  const child=spawn(process.execPath,['-r',path.join(__dirname,'registration-provider-fixture.cjs'),'server.js'],{
    env:{...process.env,OTP_DATABASE_URL:runtimeUrl.href,PORT:String(upstream),NODE_ENV:'production',APP_ENV:'staging',
      ENABLE_CLUSTER:'false',AUTH_OTP_BACKEND:'postgres',RIDES_BACKEND:syntheticMobility?'postgres':'sqlite',
      MOBILITY_MATCHING_ENABLED:syntheticMobility?'true':'false',OTP_DB_SSL:'false',ALLOW_DEV_OTP:'false',
      OTP_HMAC_KEY:'synthetic-registration-browser-hmac-not-live',
      OTP_SECRET:'synthetic-registration-browser-otp-not-live',
      STAGING_BASIC_AUTH_PASSWORD:'synthetic-registration-browser-basic-not-live',
      REGISTRATION_RESUME_ENABLED:'true',REGISTRATION_RETENTION_SECONDS:'3600',
      REGISTRATION_ORIGIN:origin,DATABASE_PATH:path.join(dir,'synthetic.sqlite'),
      EMAIL_PROVIDER:'disabled',SMS_PROVIDER:'disabled',PLACES_AUTOCOMPLETE_ENABLED:'false'},
    stdio:['ignore','inherit','inherit']
  });
  const proxy=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},(req,res)=>{
    const forward=http.request({hostname:'127.0.0.1',port:upstream,method:req.method,path:req.url,
      headers:{...req.headers,host:'127.0.0.1:4199'}},response=>{
      res.writeHead(response.statusCode,response.headers);response.pipe(res);
    });
    forward.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    req.pipe(forward);
  });
  child.on('exit',code=>{proxy.close();process.exit(code||1);});
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{child.kill('SIGTERM');proxy.close(()=>process.exit(0));});
  proxy.listen(4199,'127.0.0.1');
})().catch(error=>{console.error('Registration fixture startup failed:',error.code||error.message);process.exitCode=1;});
