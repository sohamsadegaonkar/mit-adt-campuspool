'use strict';
// Defense in depth for the two explicitly launched QA Node processes.
// This is not a network sandbox for arbitrary or untrusted application code.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dns = require('node:dns');
const dgram = require('node:dgram');
const childProcess = require('node:child_process');

function deny(message) { throw Error('QA runtime guard: ' + message); }
function responder(message) {
  return function (...args) {
    const cb = args.at(-1);
    const error = Error('QA runtime guard: ' + message);
    if (typeof cb === 'function') return queueMicrotask(() => cb(error));
    throw error;
  };
}

const role = process.env.CP_QA_EGRESS_ROLE;
if (!['fixture','gateway'].includes(role)) deny('unrecognized process role');
const providerConfiguration = /TWILIO|RESEND|BREVO|MSG91|SENDGRID|MAILGUN|VONAGE|SMTP|GOOGLE_MAPS|SUPABASE|FIREBASE|AWS_|AZURE_|_API_KEY|_TOKEN|_CREDENTIAL/i;
for (const key of Object.keys(process.env)) {
  if (providerConfiguration.test(key)) deny('provider/application credential environment key');
}
for (const key of ['SMS_PROVIDER','EMAIL_PROVIDER']){
  if (Object.hasOwn(process.env,key) && process.env[key]!=='disabled') deny('provider is not disabled');
}
const expectedDir = role === 'fixture' ? process.env.REGISTRATION_FIXTURE_DIR : process.env.CP_QA_CAPTURE_DIR;
if (!expectedDir || !/^\/tmp\/campuspool-qa-disposable\.[A-Za-z0-9]{8}\/fixtures$/.test(expectedDir) ||
    fs.realpathSync(expectedDir)!==expectedDir) deny('untrusted fixture directory');
const dirStat = fs.statSync(expectedDir);
if (!dirStat.isDirectory() || (dirStat.mode&0o077)!==0 || dirStat.uid!==process.getuid()) {
  deny('fixture directory not owned and private');
}

const isPort = port => Number.isInteger(port) && port>=1024 && port<=65535;
const outbound = new Set();
const listeners = new Set();
let allowedBind = '127.0.0.1';
if (role === 'fixture') {
  if (process.env.QA_DISPOSABLE_REGISTRATION!=='YES') deny('missing disposable fixture flag');
  const url=process.env.OTP_DATABASE_URL || '';
  const match=url.match(/^postgres:\/\/(?:postgres|campuspool_staging_app):[a-f0-9]{64}@127\.0\.0\.1:([1-9][0-9]{3,4})\/campuspool_registration_browser_test$/);
  const dbPort=+(match?.[1]||0);
  if(!match || match[0]!==url || !isPort(dbPort) || [4198,4199].includes(dbPort)) deny('non-disposable database endpoint');
  outbound.add(dbPort);
  outbound.add(4198); // Existing loopback-only fixture proxy to its app process.
  listeners.add(4198);
  listeners.add(4199);
} else {
  const port=Number(process.env.CP_QA_PORT);
  allowedBind=process.env.CP_QA_BIND;
  if (process.env.CP_QA_TEST_ONLY!=='YES' ||
      !isPort(port) || String(port)!==process.env.CP_QA_PORT || [4198,4199].includes(port) ||
      !['127.0.0.1','0.0.0.0'].includes(allowedBind) ||
      process.env.CP_QA_ORIGIN !== (allowedBind === '127.0.0.1'
        ? 'http://127.0.0.1:' + port
        : 'https://campuspool-qa-synthetic.onrender.com') ||
      Object.keys(process.env).some(key=>/^(PG|.*DATABASE_URL$)/.test(key))) {
    deny('gateway profile or database environment mismatch');
  }
  outbound.add(4199); // TLS proxy with the generated fixture CA.
  listeners.add(port);
}

const socketConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function (...all) {
  const args=Array.isArray(all[0])?all[0]:all;
  const first=args[0];
  const numericPort=Number(first && typeof first==='object'?first.port:first);
  const host=first && typeof first==='object'?first.host:args[1];
  if (host!=='127.0.0.1' || !outbound.has(numericPort)) deny('socket outside the private QA allowlist');
  return socketConnect.apply(this,all);
};
const serverListen=net.Server.prototype.listen;
net.Server.prototype.listen=function (...all) {
  const first=all[0];
  const numericPort=Number(first && typeof first==='object'?first.port:first);
  const host=first && typeof first==='object'?first.host:all[1];
  if (host!==allowedBind || !listeners.has(numericPort)) deny('listener outside the assigned QA address');
  return serverListen.apply(this,all);
};

function lookup(host,...args){
  const cb=args.at(-1);
  if (typeof cb!=='function') deny('unsupported DNS use');
  // Node's listener resolves its literal wildcard through this callback hook.
  // Synthesize it without DNS; the outbound socket guard stays loopback-only.
  const gatewayBindLiteral=role==='gateway' && allowedBind==='0.0.0.0' && host===allowedBind;
  if (host!=='127.0.0.1' && !gatewayBindLiteral) return queueMicrotask(()=>cb(Error('QA runtime guard: external DNS refused')));
  return queueMicrotask(()=>args[0]?.all ? cb(null,[{address:host,family:4}]) : cb(null,host,4));
}
dns.lookup=lookup;
for (const api of [dns, dns.Resolver.prototype, dns.promises, dns.promises.Resolver.prototype]) {
  for (const method of [...Object.keys(api),...Object.getOwnPropertyNames(Object.getPrototypeOf(api)||{})]) {
    if (/^(?:resolve|reverse|lookupService)/.test(method) && typeof api[method]==='function') {
      api[method] = api===dns.promises || api===dns.promises.Resolver.prototype
        ? async () => deny('external DNS refused') : responder('external DNS refused');
    }
  }
}
dns.promises.lookup=async (host, opts) => {
  if (host!=='127.0.0.1') deny('external DNS refused');
  return opts?.all ? [{address:host,family:4}] : {address:host,family:4};
};
globalThis.fetch=async()=>deny('fetch disabled for both QA processes');
globalThis.WebSocket=class QaNoWebSocket { constructor(){ deny('WebSocket client disabled'); } };
dgram.createSocket=()=>deny('UDP disabled');
dgram.Socket=class QaNoUdpSocket { constructor(){ deny('UDP disabled'); } };

const spawn = childProcess.spawn;
const fileSync = childProcess.execFileSync;
const permittedChildArgs=['-r',path.resolve(__dirname,'../../e2e/registration-provider-fixture.cjs'),'server.js'];
const permittedOpenSslArgs=['req','-x509','-newkey','rsa:2048','-nodes',
  '-keyout',path.join(expectedDir,'tls.key'),'-out',path.join(expectedDir,'tls.crt'),
  '-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'];
const exactArgs=(actual,expected)=>Array.isArray(actual)&&actual.length===expected.length&&
  expected.every((x,i)=>x===actual[i]);
// The exact supplied fixture generates its private test certificate, then
// launches its exact pinned app preloaded with this same network guard.
childProcess.execFileSync=function(file,args,opts){
  if(role!=='fixture'||file!=='openssl'||!exactArgs(args,permittedOpenSslArgs)||
     opts?.shell||opts?.env||opts?.cwd) deny('unexpected subprocess');
  return fileSync.call(this,file,args,opts);
};
childProcess.spawn=function(file,args,opts){
  if(role!=='fixture'||file!==process.execPath||!exactArgs(args,permittedChildArgs)||
     opts?.shell||opts?.cwd||opts?.detached||
     opts?.env?.NODE_OPTIONS!==process.env.NODE_OPTIONS||
     opts?.env?.CP_QA_EGRESS_ROLE!=='fixture') deny('unexpected subprocess');
  return spawn.call(this,file,args,opts);
};
for(const method of ['exec','execSync','execFile','fork','spawnSync']) {
  childProcess[method]=()=>deny('unexpected subprocess');
}
