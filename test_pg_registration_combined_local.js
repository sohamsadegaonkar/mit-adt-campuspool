'use strict';
// Synthetic local infrastructure only. Never called by the app or operator CLI.
// The fixture/legacy projection below is from pinned #70 026c46a.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {Client}=require('pg');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const base='f5ca368d5cf93c958b7edc79f6063ab54e1f4339';
const sqlDir=path.join(__dirname,'stage1-otp','migrations');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const version=i=>String(i).padStart(3,'0');
function safeLocal(key,name){
  const u=new URL(process.env[key]||'http://invalid');
  assert.equal(u.protocol,'postgres:');
  assert.equal(u.hostname,'127.0.0.1');
  assert.equal(u.pathname,'/'+name);
  assert.equal(u.username,'postgres');
  assert.equal(u.password+u.search+u.hash,'');
  assert.ok(Number(u.port)>=1024);
  return u;
}
async function connect(u){
  const c=new Client({connectionString:u.href,ssl:false,connectionTimeoutMillis:5000});
  await c.connect();
  return c;
}
function cli(command,u,input){
  return execFileSync(command,[
    '-h',u.hostname,'-p',u.port,'-U','postgres','-d',u.pathname.slice(1),
    ...(command==='pg_dump'?['--format=custom','--no-owner']:['--exit-on-error','--no-owner','--single-transaction'])
  ],{input,timeout:30000,stdio:['pipe','pipe','pipe'],maxBuffer:30*1024*1024});
}
async function first(c,q){return (await c.query(q)).rows[0];}
async function snapshot(c){
  const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename ~ '^(campus_|otp_)[a-z0-9_]+$' ORDER BY tablename")).rows;
  const data={};
  for(const {tablename} of tables){
    const values=(await c.query('SELECT to_jsonb(t)::text AS row FROM public."'+tablename+'" t ORDER BY to_jsonb(t)::text')).rows;
    data[tablename]={count:values.length,sha256:sha(JSON.stringify(values))};
  }
  const perms=(await c.query("SELECT table_name,grantee,privilege_type FROM information_schema.table_privileges WHERE table_schema='public' AND table_name ~ '^(campus_|otp_)[a-z0-9_]+$' AND grantee IN ('campuspool_staging_app','anon','authenticated','PUBLIC') ORDER BY 1,2,3")).rows;
  const policies=(await c.query("SELECT tablename,policyname,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public' ORDER BY 1,2")).rows;
  const ledger=(await c.query('SELECT version,checksum FROM local_rehearsal.schema_migrations ORDER BY version')).rows;
  return {data,perms,policies,ledger};
}
async function addLedger(c,v,sql){
  await c.query('INSERT INTO local_rehearsal.schema_migrations(version,checksum) VALUES($1,$2)',[v,sha(sql)]);
}
async function apply015AndRecord(c,sql){
  const wrapped=sql.match(/^((?:--[^\n]*\n)*)BEGIN;\n([\s\S]*)\nCOMMIT;\s*$/);
  assert.ok(wrapped,'015 exact wrapper required; do not guess the transaction boundary');
  assert.match(sql,/^-- Candidate migration 015:/);
  assert.ok(!/^\s*(?:BEGIN|COMMIT|ROLLBACK)\s*;/im.test(wrapped[2]));
  await c.query('BEGIN');
  try{
    await c.query(wrapped[2]);
    await addLedger(c,'015',sql);
    await c.query('COMMIT');
  }catch(e){
    await c.query('ROLLBACK');
    throw e;
  }
}
async function legacyDigest(db){
 // Compare original columns only: additive migrations 009-011 add fields
 // with defaults, so whole-row JSON hashes would give false migration drift.
 const tables={
   campus_users:[],
   campus_rides:['payment_mode','journey_stage','departed_at','pickup_at','arrived_at'],
   campus_bookings:['payment_mode','boarded_at','boarding_pin_nonce',
     'boarding_pin_expires_at','boarding_pin_attempts']
 };
 const out={};
 for(const [table,added] of Object.entries(tables)){
   const base=added.length?'to_jsonb(t)-ARRAY['+
     added.map(x=>"'"+x+"'").join(',')+']':'to_jsonb(t)';
   const q=await db.query(
     'SELECT count(*)::int AS n,md5(coalesce(string_agg(('+base+
     ')::text,\'|\' ORDER BY ('+base+')::text),\'\')) AS digest FROM public.'+table+' t');
   out[table]=q.rows[0];
 }
 return out;
}
async function seed007(db){
 const identities=Array.from({length:5},()=>crypto.randomUUID());
 for(let i=0;i<identities.length;i++)
   await db.query([
     'INSERT INTO public.campus_users(id,name,email,phone,dept,is_verified)',
     'VALUES($1,$2,$3,$4,$5,true)'
   ].join(' '),[identities[i],'Synthetic '+i,
      'synthetic'+i+'@students.mituniversity.edu.in',
      '98765432'+String(i).padStart(2,'0'),'CI']);
 const ride='ride_'+crypto.randomUUID(),active='BKG-'+crypto.randomUUID(),
   cancelled='BKG-'+crypto.randomUUID();
 await db.query([
   'INSERT INTO public.campus_rides(',
   'id,driver_user_id,driver_name,driver_email,driver_phone,dept,vehicle,',
   'vehicle_model,pickup,destination,departure_time,seats_total,seats_left,',
   'uber_benchmark,student_fare,driver_payout,note,upi_id,status)',
   "VALUES($1,$2,'Synthetic driver','driver@example.invalid','9999999999',",
   "'CI','Car','Synthetic Car','Synthetic gate','Synthetic hostel',",
   "'2027-01-02T09:00:00',2,1,80,40,36,'CI only','','active')"
 ].join(' '),[ride,identities[0]]);
 for(const [booking,user,status] of [
   [active,identities[1],'active'],[cancelled,identities[2],'cancelled']
 ]){
   await db.query([
     'INSERT INTO public.campus_bookings(',
     'booking_id,ride_id,passenger_user_id,passenger_name,passenger_email,',
     'driver_name,driver_email,driver_phone,dept,vehicle_model,pickup,',
     'destination,departure_time,student_fare,payment_status,upi_id,status,cancelled_at)',
     "VALUES($1,$2,$3,'Synthetic rider','synthetic@example.invalid',",
     "'Synthetic driver','driver@example.invalid','9999999999',",
     "'CI','Synthetic Car','Synthetic gate','Synthetic hostel',",
     "'2027-01-02T09:00:00',40,'Pending','',$4,",
     "CASE WHEN $4='cancelled' THEN clock_timestamp() ELSE NULL END)"
   ].join(' '),[booking,ride,user,status]);
 }
 return {identities,ride,active,cancelled};
}
async function seed014(db,ids){
 const addCase=await db.query(
   'INSERT INTO public.campus_booking_cases(booking_id) VALUES($1) RETURNING id',
   [ids.cancelled]);
 const caseId=addCase.rows[0].id;
 await db.query([
   'INSERT INTO public.campus_booking_case_events',
   '(case_id,actor_user_id,actor_role,reason)',
   "VALUES($1,$2,'passenger','no_response'),($1,$3,'driver','other')"
 ].join(' '),[caseId,ids.identities[2],ids.identities[0]]);
 await db.query([
   'INSERT INTO public.campus_booking_case_responses',
   '(case_id,actor_user_id,actor_role,response_code)',
   "VALUES($1,$2,'passenger','could_not_find_partner'),",
   "($1,$3,'driver','attempted_contact')"
 ].join(' '),[caseId,ids.identities[2],ids.identities[0]]);
 await db.query([
   'INSERT INTO public.campus_case_reviewer_grants',
   '(user_id,reviewer_role,expires_at)',
   "VALUES($1,'case_reviewer',clock_timestamp()+interval '2 days'),",
   "($2,'appeal_reviewer',clock_timestamp()+interval '2 days')"
 ].join(' '),[ids.identities[3],ids.identities[4]]);
 await db.query([
   'INSERT INTO public.campus_case_review_decisions',
   '(case_id,reviewer_user_id,decision_code)',
   "VALUES($1,$2,'insufficient_evidence')"
 ].join(' '),[caseId,ids.identities[3]]);
 const appeal=await db.query([
   'INSERT INTO public.campus_case_appeals',
   '(case_id,actor_user_id,reason_code)',
   "VALUES($1,$2,'technical_issue') RETURNING id"
 ].join(' '),[caseId,ids.identities[2]]);
 await db.query([
   'INSERT INTO public.campus_case_appeal_reviews',
   '(appeal_id,reviewer_user_id,result_code)',
   "VALUES($1,$2,'additional_review_required')"
 ].join(' '),[appeal.rows[0].id,ids.identities[4]]);
}
async function runtimeLogin(db,runtimeDir,checkId){
  const role='campuspool_staging_app';
  const runtime=new URL(db.href);
  runtime.username=role;
  const {PgOtpStore}=require(path.join(runtimeDir,'stage1-otp','pg-store'));
  const {PgIdentity}=require(path.join(runtimeDir,'stage1-otp','identity'));
  const {handlePgAuth}=require(path.join(runtimeDir,'stage1-otp','auth-routes'));
  const store=new PgOtpStore({connectionString:runtime.href,hmacKey:crypto.randomBytes(48).toString('hex'),ssl:false});
  const identity=new PgIdentity(store);
  const email='synthetic0@students.mituniversity.edu.in';
  let code,token;
  const mailProvider={configured:()=>true,sendOtpEmail:async(_email,otp)=>{code=otp;return {accepted:true};}};
  const call=async(route,body)=>{
    let out; const handled=await handlePgAuth({pathname:'/api/auth/'+route,method:'POST',
      store,identity,parseBody:async()=>body,getClientIp:()=> '192.0.2.41',mailProvider,
      setPostgresCookie:value=>{token=value;return true;},
      sendJson:(status,payload)=>{out={status,payload};}});
    assert.equal(handled,true);
    return out;
  };
  try{
    await store.ready();
    const access=await first(store.pool,
      "SELECT current_user AS role, rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(access,{role,rolsuper:false,rolbypassrls:false,rolcreaterole:false});
    assert.equal((await call('login-request',{identifier:email})).status,200);
    assert.match(code,/^\d{6}$/);
    assert.equal((await call('verify-email-otp',{email,otp:code,isLoginFlow:true})).status,200);
    assert.equal((await identity.getSessionUser(token)).id,checkId);
    assert.equal(await identity.getSessionUser(crypto.randomBytes(32).toString('base64url')),null);
    assert.equal((await first(store.pool,"SELECT count(*)::int AS n FROM campus_bookings WHERE payment_status='Pending'")).n,2);
  }finally{await store.close();}
}
async function roleAccess(c){
  return (await c.query("SELECT r, has_table_privilege(r,'public.campus_booking_cases','SELECT') AS can_read, has_table_privilege(r,'public.campus_case_appeals','SELECT') AS can_appeals FROM (VALUES ('anon'),('authenticated'),('campuspool_staging_app')) AS x(r) ORDER BY r")).rows;
}
test('combined registration: ordered legacy preservation, atomic 015 evidence and separate cold restore',{timeout:120000},async t=>{
  assert.equal(process.env.CP_COMBINED_LOCAL,'YES');
  const src=safeLocal('CP_COMBINED_SOURCE','campuspool_combined_source');
  const dst=safeLocal('CP_COMBINED_RESTORE','campuspool_combined_restore');
  assert.notEqual(src.port,dst.port);
  const runtimeDir=path.resolve(process.env.CP_COMBINED_BASE_DIR);
  for(const f of ['stage1-otp/pg-store.js','stage1-otp/identity.js','stage1-otp/auth-routes.js','stage1-otp/twilio-verify.js','sms-provider.js']){
    assert.equal(execFileSync('git',['hash-object',path.join(runtimeDir,f)],{encoding:'utf8'}).trim(),
      execFileSync('git',['rev-parse',base+':'+f],{encoding:'utf8'}).trim(),f);
  }
  const source=await connect(src),target=await connect(dst);
  try{
    const sys="SELECT system_identifier::text AS id FROM pg_control_system()";
    assert.notEqual((await first(source,sys)).id,(await first(target,sys)).id);
    for(const c of [source,target]){
      assert.equal((await first(c,"SELECT to_regclass('public.campus_users') AS t")).t,null,'fresh database required');
      await c.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$;");
    }
    await source.query('CREATE SCHEMA local_rehearsal; CREATE TABLE local_rehearsal.schema_migrations(version text PRIMARY KEY, checksum text NOT NULL)');
    const files=fs.readdirSync(sqlDir).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort();
    assert.deepEqual(files.map(f=>f.slice(0,3)),Array.from({length:15},(_,i)=>version(i+1)));
    const all=files.map(f=>fs.readFileSync(path.join(sqlDir,f),'utf8'));
    for(let i=0;i<8;i++){await source.query(all[i]);await addLedger(source,version(i+1),all[i]);}
    const ids=await seed007(source),legacy=await legacyDigest(source);
    for(let i=8;i<14;i++){
      await source.query(all[i]);await addLedger(source,version(i+1),all[i]);
      assert.deepEqual(await legacyDigest(source),legacy,'baseline data changed at '+version(i+1));
    }
    const bookingRows=await source.query("SELECT payment_mode,payment_status,status FROM campus_bookings ORDER BY status");
    assert.deepEqual(bookingRows.rows,[
      {payment_mode:'legacy',payment_status:'Pending',status:'active'},
      {payment_mode:'legacy',payment_status:'Pending',status:'cancelled'}
    ]);
    await seed014(source,ids);
    await source.query('ALTER ROLE campuspool_staging_app LOGIN');
    const pgis=(await first(source,"SELECT extversion FROM pg_extension WHERE extname='postgis'")).extversion;
    const old=await snapshot(source);
    assert.deepEqual(old.ledger.map(r=>r.version),files.slice(0,14).map(f=>f.slice(0,3)));
    assert.equal(old.data.campus_case_appeals.count,1);
    const archive=cli('pg_dump',src);
    assert.equal(archive.subarray(0,5).toString('ascii'),'PGDMP');
    // Dump has database ACLs, not role definitions. Bootstrap least-privilege
    // target roles independently; never dump or copy source credentials.
    await target.query('CREATE ROLE campuspool_staging_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    cli('pg_restore',dst,archive);
    const restored=await snapshot(target);
    assert.deepEqual(restored,old);
    assert.equal((await first(target,"SELECT to_regclass('public.campus_pending_registrations') AS t")).t,null);
    assert.deepEqual(await roleAccess(target),[
      {r:'anon',can_read:false,can_appeals:false},{r:'authenticated',can_read:false,can_appeals:false},
      {r:'campuspool_staging_app',can_read:true,can_appeals:true}
    ]);
    await runtimeLogin(dst,runtimeDir,ids.identities[0]);
    // In this disposable harness alone, force ledger insertion to fail after
    // the DDL statements. Neither schema nor ledger may survive the rollback.
    await source.query("ALTER TABLE local_rehearsal.schema_migrations ADD CONSTRAINT fixture_reject_015 CHECK (version<>'015')");
    await assert.rejects(apply015AndRecord(source,all[14]),{code:'23514'});
    assert.equal((await first(source,"SELECT to_regclass('public.campus_pending_registrations') AS t")).t,null);
    assert.deepEqual(await snapshot(source),old);
    await source.query('ALTER TABLE local_rehearsal.schema_migrations DROP CONSTRAINT fixture_reject_015');
    await apply015AndRecord(source,all[14]);
    const after=await snapshot(source);
    assert.deepEqual(after.ledger.at(-1),{version:'015',checksum:sha(all[14])});
    assert.equal(after.ledger.length,15);
    assert.equal(after.data.campus_pending_registrations.count,0);
    for(const [k,v] of Object.entries(old.data))assert.deepEqual(after.data[k],v,k);
    assert.deepEqual(after.perms.filter(x=>x.table_name!=='campus_pending_registrations'),old.perms);
    assert.deepEqual(after.policies.filter(x=>x.tablename!=='campus_pending_registrations'),old.policies);
    const acl=await first(source,"SELECT has_table_privilege('anon','public.campus_pending_registrations','SELECT') AS anon, has_table_privilege('authenticated','public.campus_pending_registrations','SELECT') AS authenticated, has_table_privilege('campuspool_staging_app','public.campus_pending_registrations','SELECT') AS app");
    assert.deepEqual(acl,{anon:false,authenticated:false,app:true});
    await runtimeLogin(src,__dirname,ids.identities[0]);
    t.diagnostic('CP_COMBINED_RESULT '+JSON.stringify({base,postgres:17,postgis:pgis,versions:after.ledger.map(x=>x.version),legacyConfirmedCancelled:true,caseAppealRows:true,coldRestoreSeparateCluster:true,restoreDataDigestAndAclMatch:true,baseLoginOnRestored014:true,candidateLoginAfter015:true,ledgerFailureRollback:true,liveOrOperatorMigration:false}));
  }finally{await source.end();await target.end();}
});
