'use strict';
// Shared PostgreSQL OTP store. Code/recipient secrets never enter the database.
const crypto = require('node:crypto');
const { Pool } = require('pg');
const {VERIFICATION}=require('./twilio-verify');
const TTL_SECONDS=300, COOLDOWN_SECONDS=60, PROOF_SECONDS=600, MAX_ATTEMPTS=6;
// Preserve the existing schema’s five-count row constraint. The durable
// target-wide rate bucket is authoritative for all six attempts and cooldowns.
const ROW_ATTEMPT_CAP=5, LOCK_SECONDS=600, SEND_LIMIT=4, SEND_WINDOW_SECONDS=600;
const PURPOSES=new Set(['login','signup_email','signup_phone','signup_draft_email','signup_draft_phone','signup_recovery_email','signup_recovery_phone']);

class OtpError extends Error {
  constructor(code,status=400,retryAfter=null) {
    super(code); this.code=code; this.status=status; this.retryAfter=retryAfter;
  }
}
function normalize(channel,value) {
  if(typeof value!=='string') throw new OtpError('INVALID_IDENTIFIER');
  if(channel==='email') {
    const x=value.trim().toLowerCase();
    if(x.length>254 || !/^[a-z0-9._%+-]+@(students\.)?mituniversity\.edu\.in$/.test(x)) throw new OtpError('INVALID_EMAIL');
    return x;
  }
  if(channel==='sms') {
    const digits=value.replace(/\D/g,'');
    const x=digits.length===12 && digits.startsWith('91')?digits.slice(2):digits;
    if(!/^[6-9][0-9]{9}$/.test(x)) throw new OtpError('INVALID_PHONE');
    return x;
  }
  throw new OtpError('INVALID_CHANNEL');
}
function checkPurpose(purpose,channel,registration,recovery) {
  const draft=purpose==='signup_draft_email'||purpose==='signup_draft_phone';
  const recover=purpose==='signup_recovery_email'||purpose==='signup_recovery_phone';
  if(!PURPOSES.has(purpose) || (purpose==='signup_phone'||purpose==='signup_draft_phone'||purpose==='signup_recovery_phone') !== (channel==='sms') ||
     draft!==!!registration || recover!==!!recovery || (recover&&(typeof recovery.recoveryCandidate!=='function'||typeof recovery.recoverVerifiedContact!=='function')) ||
     (draft&&(!registration.drafts||!registration.resumeToken)))
    throw new OtpError('INVALID_PURPOSE');
}
function retrySeconds(date) { return Math.max(1,Math.ceil((new Date(date).getTime()-Date.now())/1000)); }
function deliveryError(code,deadline) {
  return new OtpError(code,503,+deadline>Date.now()?retrySeconds(deadline):null);
}

class PgOtpStore {
  constructor({connectionString=process.env.OTP_DATABASE_URL,hmacKey=process.env.OTP_HMAC_KEY,
               ssl=process.env.OTP_DB_SSL==='true',pool,maxConnections=5}={}) {
    if(typeof hmacKey!=='string'||hmacKey.length<32) throw Error('OTP_HMAC_KEY must be a private random secret (32+ characters)');
    if(!pool&&!connectionString) throw Error('OTP_DATABASE_URL must be configured for PostgreSQL OTP');
    this.key=hmacKey;
    this.pool=pool||new Pool({connectionString,ssl:ssl?{rejectUnauthorized:true}:undefined,
      max:maxConnections,connectionTimeoutMillis:5000,idleTimeoutMillis:10000});
    this.ownsPool=!pool;
  }
  digest(label,data) {
    return crypto.createHmac('sha256',this.key).update(label).update(':').update(String(data)).digest('hex');
  }
  targetDigest(channel,target) {return this.digest('identity',channel+':'+target);}
  codeDigest(id,purpose,channel,targetHash,code) {
    return this.digest('otp',[id,purpose,channel,targetHash,code].join(':'));
  }
  recoveryCodeDigest(id,purpose,channel,targetHash,code,draftId) {
    return this.digest('otp-recovery-v1',JSON.stringify([id,purpose,channel,targetHash,code,draftId]));
  }
  async ready() {
    await this.pool.query('SELECT 1 FROM otp_challenges LIMIT 0');
    await this.pool.query('SELECT 1 FROM otp_rate_buckets LIMIT 0');
  }
  async close() {if(this.ownsPool) await this.pool.end();}
  async tx(fn) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');const result=await fn(client);
      await client.query('COMMIT');return result;
    } catch(e) {try {await client.query('ROLLBACK');} catch(_){} throw e;}
    finally {client.release();}
  }
  async rate(client,label,key,limit,windowSeconds) {
    const bucket=this.digest('rate:'+label,key);
    const sql=[
      'INSERT INTO otp_rate_buckets (bucket_key,attempts,expires_at)',
      "VALUES ($1,1,now()+($2::int * interval '1 second'))",
      'ON CONFLICT (bucket_key) DO UPDATE SET',
      'attempts=CASE WHEN otp_rate_buckets.expires_at<=now() THEN 1 ELSE otp_rate_buckets.attempts+1 END,',
      "expires_at=CASE WHEN otp_rate_buckets.expires_at<=now() THEN now()+($2::int * interval '1 second')",
      'ELSE otp_rate_buckets.expires_at END RETURNING attempts,expires_at'
    ].join(' ');
    const r=await client.query(sql,[bucket,windowSeconds]);
    if(r.rows[0].attempts>limit) throw new OtpError('RATE_LIMITED',429,retrySeconds(r.rows[0].expires_at));
  }
  // Public login requests consume shared rate buckets whether or not an
  // account exists. This prevents unknown identifiers bypassing throttling.
  async throttleLoginLookup({identifier,ip}) {
    const value = String(identifier || '').trim().toLowerCase();
    if (value.length < 3 || value.length > 254) throw new OtpError('INVALID_IDENTIFIER');
    await this.tx(async client => {
      await this.rate(client, 'login-lookup-ip', ip || 'unknown', 12, 600);
      await this.rate(client, 'login-lookup-target', this.digest('login-target',value), 4, 600);
      // Identical cooldown for registered and unregistered identifiers.
      await this.rate(client, 'login-lookup-cooldown', this.digest('login-target',value), 1, 60);
    });
  }

  guessKey(targetHash) {return this.digest('rate:otp-code-guess',targetHash);}
  async checkOtpLock(client,targetHash) {
    const {rows:[row]}=await client.query(
      'SELECT expires_at FROM otp_rate_buckets WHERE bucket_key=$1 AND attempts>=$2 AND expires_at>now()',
      [this.guessKey(targetHash),MAX_ATTEMPTS]);
    if(row)throw new OtpError('OTP_LOCKED',403,retrySeconds(row.expires_at));
  }
  async reserveOtpGuess(client,targetHash) {
    // Requests and resends share the same per-contact budget; neither a new
    // challenge row nor a changed provider SID can reset it. Atomically extend
    // the lock window when the sixth attempt is reserved.
    const {rows:[row]}=await client.query([
      'INSERT INTO otp_rate_buckets (bucket_key,attempts,expires_at)',
      "VALUES ($1,1,now()+($2::int * interval '1 second'))",
      'ON CONFLICT (bucket_key) DO UPDATE SET',
      'attempts=CASE WHEN otp_rate_buckets.expires_at<=now() THEN 1 ELSE otp_rate_buckets.attempts+1 END,',
      'expires_at=CASE WHEN otp_rate_buckets.expires_at<=now() OR otp_rate_buckets.attempts+1 >= $3::int',
      "THEN now()+($2::int * interval '1 second') ELSE otp_rate_buckets.expires_at END",
      'WHERE otp_rate_buckets.expires_at<=now() OR otp_rate_buckets.attempts<$3::int',
      'RETURNING attempts,expires_at'
    ].join(' '),[this.guessKey(targetHash),LOCK_SECONDS,MAX_ATTEMPTS]);
    if(!row){await this.checkOtpLock(client,targetHash);throw new OtpError('OTP_LOCKED',403,LOCK_SECONDS);}
    return row;
  }
  async clearOtpGuesses(client,targetHash) {
    await client.query('DELETE FROM otp_rate_buckets WHERE bucket_key=$1',[this.guessKey(targetHash)]);
  }
  providerMarker(id,targetHash,service,sid,recoveryId=null) {
    // The provider SID is a non-secret routing reference. Authenticate the
    // versioned value and bind it to this row/service. Local HMACs are hex only.
    const fields=[id,targetHash,service,sid];
    if(recoveryId)fields.push('recovery',recoveryId);
    return 'tv1:'+sid+':'+this.digest('twilio-verify',fields.join(':')).slice(0,24);
  }
  async reserveSendCooldown(client,targetHash) {
    // One durable reservation per normalized contact and channel, regardless
    // of purpose or delivery outcome. Commit it with the challenge before I/O.
    const key=this.digest('rate:otp-send-cooldown',targetHash);
    const {rows:[reservation]}=await client.query([
      'INSERT INTO otp_rate_buckets (bucket_key,attempts,expires_at)',
      "VALUES ($1,1,clock_timestamp()+($2::int * interval '1 second'))",
      'ON CONFLICT (bucket_key) DO UPDATE SET attempts=1,',
      "expires_at=clock_timestamp()+($2::int * interval '1 second')",
      'WHERE otp_rate_buckets.expires_at<=clock_timestamp() RETURNING expires_at'
    ].join(' '),[key,COOLDOWN_SECONDS]);
    if(reservation)return reservation.expires_at;
    const {rows:[row]}=await client.query(
      'SELECT expires_at FROM otp_rate_buckets WHERE bucket_key=$1',[key]);
    throw new OtpError('RESEND_COOLDOWN',429,row?retrySeconds(row.expires_at):COOLDOWN_SECONDS);
  }
  async issue({purpose,channel,target,ip,deliver,remote=null,registration=null,recovery=null}) {
    checkPurpose(purpose,channel,registration,recovery);
    const normalized=normalize(channel,target);
    if(remote&&channel!=='sms')throw new OtpError('INVALID_PURPOSE');
    if(!remote&&typeof deliver!=='function') throw Error('Delivery callback required');
    const targetHash=this.targetDigest(channel,normalized);

    await this.checkOtpLock(this.pool,targetHash);
    // Count even rejected resends; otherwise cooldown can bypass IP throttling.
    await this.tx(async client=>{
      await this.rate(client,'send-ip',ip||'unknown',10,60);
      await this.rate(client,'send-target',targetHash,SEND_LIMIT,SEND_WINDOW_SECONDS);
    });
    if(remote)return this.issueRemote({purpose,channel,normalized,targetHash,remote,registration,recovery});
    const id=crypto.randomUUID();
    const code=crypto.randomInt(100000,1000000).toString();
    const {deadline,recoveryId}=await this.tx(async client=>{
      const deadline=await this.reserveSendCooldown(client,targetHash);
      // Claim the challenge row before looking up the draft, in the same
      // order as verification and remote issue. This placeholder cannot
      // verify and is replaced by the bound digest in this transaction.
      const hashed=recovery?this.digest('otp-recovery-pending',id)
        :this.codeDigest(id,purpose,channel,targetHash,code);
      const sql=[
        'INSERT INTO otp_challenges',
        '(id,purpose,channel,target_hash,code_hmac,state,expires_at,resend_at)',
        "VALUES ($1::uuid,$2,$3,$4,$5,'pending',",
        "now()+($6::int*interval '1 second'),now()+($7::int*interval '1 second'))",
        'ON CONFLICT (purpose,channel,target_hash) DO UPDATE SET',
        'id=EXCLUDED.id,code_hmac=EXCLUDED.code_hmac,state=EXCLUDED.state,',
        'expires_at=EXCLUDED.expires_at,resend_at=EXCLUDED.resend_at,',
        'attempt_count=0,verified_at=NULL,proof_hash=NULL,proof_expires_at=NULL,',
        'proof_consumed_at=NULL,updated_at=now()',
        'WHERE otp_challenges.resend_at<=now() RETURNING id'
      ].join(' ');
      const r=await client.query(sql,[id,purpose,channel,targetHash,hashed,TTL_SECONDS,COOLDOWN_SECONDS]);
      if(r.rows.length!==1) throw new OtpError('RESEND_COOLDOWN',429,COOLDOWN_SECONDS);
      await this.checkOtpLock(client,targetHash);
      const recoveryId=recovery?await recovery.recoveryCandidate(client,{channel,target:normalized}):null;
      if(recoveryId){
        const bound=await client.query(
          "UPDATE otp_challenges SET code_hmac=$2 WHERE id=$1 AND state='pending' RETURNING id",
          [id,this.recoveryCodeDigest(id,purpose,channel,targetHash,code,recoveryId)]);
        if(bound.rowCount!==1)throw new OtpError('OTP_UNAVAILABLE');
      }
      if(registration)await registration.drafts.bindIssuedChallenge(client,{
        resumeToken:registration.resumeToken,channel,target:normalized,challengeId:id
      });
      return {deadline,recoveryId};
    });
    if(recovery&&(!recoveryId||
        await recovery.recoveryCandidate(this.pool,{channel,target:normalized})!==recoveryId)){
      await this.pool.query("UPDATE otp_challenges SET state='failed',updated_at=now() WHERE id=$1 AND state='pending'",[id]);
      return {ok:true,expiresInSeconds:TTL_SECONDS,resendAfterSeconds:COOLDOWN_SECONDS};
    }
    // Provider I/O must happen outside SQL locks; pending codes cannot verify.
    try {
      const result=await deliver({target:normalized,code,purpose,channel});
      if(!result?.accepted)throw Error('PROVIDER_REJECTED');
    } catch(_) {
      // Fail closed without releasing either cooldown reservation.
      await this.pool.query("UPDATE otp_challenges SET state='failed',updated_at=now() WHERE id=$1 AND state='pending'",[id]);
      throw deliveryError('DELIVERY_UNAVAILABLE',deadline);
    }
    const active=await this.pool.query(
      "UPDATE otp_challenges SET state='active',updated_at=now() WHERE id=$1 AND state='pending' AND expires_at>now() RETURNING id",[id]);
    if(!active.rowCount) throw deliveryError('DELIVERY_EXPIRED',deadline);
    return {ok:true,expiresInSeconds:TTL_SECONDS,resendAfterSeconds:COOLDOWN_SECONDS};
  }
  async issueRemote({purpose,channel,normalized,targetHash,remote,registration=null,recovery=null}) {
    const id=crypto.randomUUID();
    // Keep the last confirmed provider association, expiry and attempt count
    // during I/O. A pending row cannot issue proof. Do not supersede another
    // provider operation during its bounded request window, or a live proof.
    const {current,deadline,recoveryId,draftRevision}=await this.tx(async client=>{
      const deadline=await this.reserveSendCooldown(client,targetHash);
      const r=await client.query([
      'INSERT INTO otp_challenges (id,purpose,channel,target_hash,code_hmac,state,expires_at,resend_at,updated_at)',
      "VALUES ($1,$2,$3,$4,$5,'pending',now(),now()+($6::int * interval '1 second'),clock_timestamp())",
      'ON CONFLICT (purpose,channel,target_hash) DO UPDATE SET',
      "state=CASE WHEN otp_challenges.state='locked' THEN 'locked' ELSE 'pending' END,resend_at=EXCLUDED.resend_at,updated_at=clock_timestamp()",
      'WHERE otp_challenges.resend_at<=now()',
      "AND (otp_challenges.state<>'pending' OR otp_challenges.updated_at<=now()-interval '12 seconds')",
      "AND NOT (otp_challenges.state='verified' AND otp_challenges.proof_expires_at>now())",
      'RETURNING id,code_hmac,attempt_count,state,updated_at::text AS generation'
    ].join(' '),[id,purpose,channel,targetHash,this.digest('twilio-pending',id),COOLDOWN_SECONDS]);
      if(!r.rowCount)throw new OtpError('RESEND_COOLDOWN',429,COOLDOWN_SECONDS);
      await this.checkOtpLock(client,targetHash);
      const draft=registration?await registration.drafts.assertCanIssue(client,{
        resumeToken:registration.resumeToken,channel,target:normalized
      }):null;
      const recoveryId=recovery?await recovery.recoveryCandidate(client,{channel,target:normalized}):null;
      return {current:r.rows[0],deadline,recoveryId,draftRevision:draft?.row_revision};
    });
    // Ineligible recovery reserves the same cooldown without sending an SMS
    // or creating a provider binding. The HTTP handler gives the same reply.
    if(recovery&&(!recoveryId||!remote.allowed(normalized))){
      await this.pool.query(
        "UPDATE otp_challenges SET state='failed',code_hmac=$3,updated_at=clock_timestamp() WHERE id=$1 AND updated_at=$2::timestamptz AND state='pending'",
        [current.id,current.generation,this.digest('twilio-pending',current.id)]);
      return {ok:true,expiresInSeconds:TTL_SECONDS,resendAfterSeconds:COOLDOWN_SECONDS};
    }
    const service=remote.service();
    const priorSid=current.code_hmac.trim().split(':')[1];
    const binding=VERIFICATION.test(priorSid)&&current.code_hmac.trim()===this.providerMarker(current.id,targetHash,service,priorSid,recoveryId);
    let started;
    try {
      started=await remote.start(normalized);
      if(!VERIFICATION.test(started?.sid)||!Number.isFinite(started.createdAt))throw Error('PROVIDER_REJECTED');
    } catch(_) {
      // A lost send reply is not proof the provider replaced or rejected the
      // challenge. Preserve its binding and attempts and keep verification off.
      await this.pool.query(
        "UPDATE otp_challenges SET state=$3,updated_at=clock_timestamp() WHERE id=$1 AND updated_at=$2::timestamptz AND state IN ('pending','locked')",
        [current.id,current.generation,current.state==='locked'?'locked':'failed']);
      throw deliveryError('DELIVERY_UNAVAILABLE',deadline);
    }
    const same=binding&&started.sid===priorSid;
    const nextId=same?current.id:crypto.randomUUID();
    const attempts=same?current.attempt_count:0;
    const expires=new Date(Math.min(Date.now()+TTL_SECONDS*1000,started.createdAt+TTL_SECONDS*1000));
    const row=await this.tx(async client=>{
      const saved=await client.query([
        'UPDATE otp_challenges SET id=$3,code_hmac=$4,attempt_count=$5,',
        'expires_at=CASE WHEN $6::boolean THEN LEAST(expires_at,$7::timestamptz) ELSE $7::timestamptz END,',
        "state=CASE WHEN $8::boolean THEN 'locked'",
        "WHEN (CASE WHEN $6::boolean THEN LEAST(expires_at,$7::timestamptz) ELSE $7::timestamptz END)>now() THEN CASE WHEN $9::boolean THEN 'pending' ELSE 'active' END ELSE 'failed' END,",
        'verified_at=NULL,proof_hash=NULL,proof_expires_at=NULL,proof_consumed_at=NULL,updated_at=clock_timestamp()',
        "WHERE id=$1 AND updated_at=$2::timestamptz AND state IN ('pending','locked') RETURNING state,expires_at"
      ].join(' '),[current.id,current.generation,nextId,this.providerMarker(nextId,targetHash,service,started.sid,recoveryId),attempts,same,expires,same&&current.state==='locked',!!registration]);
      const row=saved.rows[0];
      if(row?.state==='pending'&&registration){
        // Link the definitive provider challenge ID and activate it in the
        // same transaction; a draft changed during delivery is rejected.
        await registration.drafts.bindIssuedChallenge(client,{
          resumeToken:registration.resumeToken,channel,target:normalized,challengeId:nextId,expectedRevision:draftRevision
        });
        const active=await client.query(
          "UPDATE otp_challenges SET state='active',updated_at=clock_timestamp() WHERE id=$1 AND state='pending' AND expires_at>now() RETURNING state,expires_at",
          [nextId]);
        if(active.rowCount!==1)throw deliveryError('DELIVERY_EXPIRED',deadline);
        return active.rows[0];
      }
      return row;
    });
    if(row?.state==='locked')throw new OtpError('OTP_LOCKED',403,COOLDOWN_SECONDS);
    if(row?.state!=='active')throw deliveryError('DELIVERY_EXPIRED',deadline);
    return {ok:true,expiresInSeconds:Math.min(TTL_SECONDS,retrySeconds(row.expires_at)),resendAfterSeconds:COOLDOWN_SECONDS};
  }
  async verify({purpose,channel,target,code,ip,remote=null,registration=null,recovery=null}) {
    checkPurpose(purpose,channel,registration,recovery);
    const normalized=normalize(channel,target);
    if(typeof code!=='string'||!/^[0-9]{6}$/.test(code)) throw new OtpError('INVALID_OTP_FORMAT');
    const targetHash=this.targetDigest(channel,normalized);
    // Persist abuse counters even when a code is expired, locked or invalid.
    await this.tx(async client=>{
      await this.rate(client,'verify-ip',ip||'unknown',30,60);
      await this.rate(client,'verify-target',targetHash,15,600);
    });
    await this.checkOtpLock(this.pool,targetHash);
    if(remote){
      if(channel!=='sms')throw new OtpError('INVALID_PURPOSE');
      return this.verifyRemote({purpose,channel,targetHash,normalized,code,remote,registration,recovery});
    }
    return this.tx(async client=>{
      const r=await client.query(
        'SELECT id,code_hmac,state,attempt_count,expires_at FROM otp_challenges WHERE purpose=$1 AND channel=$2 AND target_hash=$3 FOR UPDATE',
        [purpose,channel,targetHash]);
      if(!r.rows.length) throw new OtpError('NO_OTP_REQUESTED');
      const c=r.rows[0];
      if(registration)await registration.drafts.assertBoundChallenge(client,{
        resumeToken:registration.resumeToken,channel,target:normalized,challengeId:c.id
      });
      if(c.state==='verified') throw new OtpError('OTP_ALREADY_USED');
      if(c.state==='locked') throw new OtpError('OTP_LOCKED',403);
      if(c.state!=='active') throw new OtpError('OTP_UNAVAILABLE');
      if(new Date(c.expires_at).getTime()<=Date.now()) throw new OtpError('OTP_EXPIRED');
      await this.checkOtpLock(client,targetHash);
      if(!/^[0-9a-f]{64}$/.test(c.code_hmac))throw new OtpError('OTP_UNAVAILABLE');
      const recoveryId=recovery?await recovery.recoveryCandidate(client,{channel,target:normalized}):null;
      if(recovery&&!recoveryId)throw new OtpError('OTP_UNAVAILABLE');
      const expected=recovery
        ? this.recoveryCodeDigest(c.id,purpose,channel,targetHash,code,recoveryId)
        : this.codeDigest(c.id,purpose,channel,targetHash,code);
      const valid=crypto.timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(c.code_hmac,'hex'));
      if(!valid) {
        const attempt=await this.reserveOtpGuess(client,targetHash);
        const attempts=attempt.attempts, locked=attempts>=MAX_ATTEMPTS;
        await client.query("UPDATE otp_challenges SET attempt_count=$2,state=$3,updated_at=now() WHERE id=$1",
          [c.id,Math.min(attempts,ROW_ATTEMPT_CAP),locked?'locked':'active']);
        // Return a failed result rather than throwing: failed-attempt update must COMMIT.
        return {ok:false,error:locked?'OTP_LOCKED':'INVALID_OTP',
          attemptsRemaining:Math.max(0,MAX_ATTEMPTS-attempts),...(locked?{retryAfter:retrySeconds(attempt.expires_at)}:{})};
      }
      await this.clearOtpGuesses(client,targetHash);
      return this.finishProof(client,{id:c.id,channel,normalized,registration,recovery,recoveryId});
    });
  }
  async issueProof(client,id) {
    const proof=crypto.randomBytes(32).toString('base64url');
    const proofHash=crypto.createHash('sha256').update(proof).digest('hex');
    await client.query([
      "UPDATE otp_challenges SET state='verified',verified_at=now(),",
      "proof_hash=$2,proof_expires_at=now()+($3::int * interval '1 second'),updated_at=now() WHERE id=$1"
    ].join(' '),[id,proofHash,PROOF_SECONDS]);
    return {ok:true,proof};
  }
  async finishProof(client,{id,channel,normalized,registration,recovery,recoveryId}) {
    if(recovery){
      if(!recoveryId)throw new OtpError('OTP_UNAVAILABLE');
      const restored=await recovery.recoverVerifiedContact(client,{
        channel,target:normalized,expectedDraftId:recoveryId
      });
      if(!restored)throw new OtpError('OTP_UNAVAILABLE');
      await this.issueProof(client,id);
      await client.query('UPDATE otp_challenges SET proof_consumed_at=now(),updated_at=now() WHERE id=$1',[id]);
      return {ok:true,recovery:restored};
    }
    const result=await this.issueProof(client,id);
    if(registration){
      const state=await registration.drafts.recordVerifiedChallenge(client,{
        resumeToken:registration.resumeToken,channel,target:normalized,challengeId:id
      });
      return {ok:true,registration:state};
    }
    return result;
  }
  async verifyRemote({purpose,channel,targetHash,normalized,code,remote,registration=null,recovery=null}) {
    const claim=await this.tx(async client=>{
      const {rows}=await client.query(
        'SELECT id,code_hmac,state,attempt_count,expires_at FROM otp_challenges WHERE purpose=$1 AND channel=$2 AND target_hash=$3 FOR UPDATE',
        [purpose,channel,targetHash]);
      const c=rows[0];
      if(!c)throw new OtpError('NO_OTP_REQUESTED');
      if(c.state==='verified')throw new OtpError('OTP_ALREADY_USED');
      if(c.state==='locked')throw new OtpError('OTP_LOCKED',403);
      if(c.state!=='active')throw new OtpError('OTP_UNAVAILABLE');
      if(new Date(c.expires_at).getTime()<=Date.now())throw new OtpError('OTP_EXPIRED');
      const marker=c.code_hmac.trim();
      const sid=marker.split(':')[1];
      if(registration)await registration.drafts.assertBoundChallenge(client,{
        resumeToken:registration.resumeToken,channel,target:normalized,challengeId:c.id
      });
      const recoveryId=recovery?await recovery.recoveryCandidate(client,{channel,target:normalized}):null;
      if((recovery&&(!recoveryId||!remote.allowed(normalized)))||
          !VERIFICATION.test(sid)||marker!==this.providerMarker(c.id,targetHash,remote.service(),sid,recoveryId)){
        throw new OtpError('OTP_UNAVAILABLE');
      }
      const attempt=await this.reserveOtpGuess(client,targetHash);
      const {rows:[lease]}=await client.query(
        "UPDATE otp_challenges SET state='pending',attempt_count=$2,updated_at=clock_timestamp() WHERE id=$1 RETURNING updated_at::text AS generation",
        [c.id,Math.min(attempt.attempts,ROW_ATTEMPT_CAP)]);
      return {id:c.id,sid,marker,recoveryId,attempts:attempt.attempts,expiresAt:attempt.expires_at,generation:lease.generation};
    });
    // No provider I/O while holding a PostgreSQL row lock.
    let outcome;
    try{outcome=await remote.check(normalized,claim.sid,code);}catch(_){outcome='unavailable';}
    return this.tx(async client=>{
      const {rows}=await client.query(
        "SELECT id FROM otp_challenges WHERE id=$1 AND state='pending' AND code_hmac=$2 AND updated_at=$3::timestamptz AND expires_at>now() FOR UPDATE",
        [claim.id,claim.marker,claim.generation]);
      if(!rows.length)throw new OtpError('OTP_UNAVAILABLE');
      if(outcome==='approved'){
        await this.clearOtpGuesses(client,targetHash);
        return this.finishProof(client,{id:claim.id,channel,normalized,registration,recovery,recoveryId:claim.recoveryId});
      }
      const locked=claim.attempts>=MAX_ATTEMPTS;
      const state=locked?'locked':outcome==='invalid'?'active':'failed';
      await client.query('UPDATE otp_challenges SET state=$2,updated_at=now() WHERE id=$1',[claim.id,state]);
      return {ok:false,error:locked?'OTP_LOCKED':outcome==='invalid'?'INVALID_OTP':'OTP_UNAVAILABLE',
        attemptsRemaining:state==='active'?MAX_ATTEMPTS-claim.attempts:0,
        ...(locked?{retryAfter:retrySeconds(claim.expiresAt)}:{})};
    });
  }
  async consumeRegistration({email,emailProof,phone,phoneProof}) {
    const e=normalize('email',email),p=normalize('sms',phone);
    const hashProof=token=>{
      if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new OtpError('INVALID_PROOF',403);
      return crypto.createHash('sha256').update(token).digest('hex');
    };
    const params=[this.targetDigest('email',e),hashProof(emailProof),
      this.targetDigest('sms',p),hashProof(phoneProof)];
    return this.tx(async client=>{
      const r=await client.query([
        'SELECT id FROM otp_challenges WHERE',
        "((purpose='signup_email' AND channel='email' AND target_hash=$1 AND proof_hash=$2)",
        "OR (purpose='signup_phone' AND channel='sms' AND target_hash=$3 AND proof_hash=$4))",
        "AND state='verified' AND proof_expires_at>now() AND proof_consumed_at IS NULL",
        'ORDER BY purpose FOR UPDATE'
      ].join(' '),params);
      if(r.rows.length!==2) throw new OtpError('VERIFICATION_REQUIRED',403);
      await client.query(
        'UPDATE otp_challenges SET proof_consumed_at=now(),updated_at=now() WHERE id=ANY($1::uuid[])',
        [r.rows.map(x=>x.id)]);
      return true;
    });
  }
}
module.exports={PgOtpStore,OtpError,normalize,TTL_SECONDS,COOLDOWN_SECONDS,PROOF_SECONDS,MAX_ATTEMPTS};
