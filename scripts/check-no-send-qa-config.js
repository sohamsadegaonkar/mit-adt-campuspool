'use strict';

// Source-only preflight. Configuration consistency is not proof of isolation.
// Not imported by server.js; it never opens a socket or sends a message.
const credentialPrefix = /^(?:SMTP_|RESEND_|BREVO_|TWILIO_|MSG91_|SENDGRID_|MAILGUN_|POSTMARK_|AWS_SES_)/i;
const isSet = (value) => value !== undefined && String(value).trim() !== '';

function secureOrigin(value) {
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === 'https:' && endpoint.origin === value &&
      endpoint.hostname.includes('.') &&
      !/^(?:\d+\.){3}\d+$|\.(?:localhost|local|internal)$/i.test(endpoint.hostname);
  } catch { return false; }
}

function dedicatedDatabase(env) {
  try {
    const db = new URL(env.OTP_DATABASE_URL);
    const name = decodeURIComponent(db.pathname.slice(1));
    const role = decodeURIComponent(db.username);
    // This is a dedicated endpoint plus a separately named database and role.
    // Attest actual DB/project identity and permissions before enabling any host.
    return ['postgres:', 'postgresql:'].includes(db.protocol) &&
      !!db.password && !db.hash &&
      /^[a-z0-9_]+$/.test(name) && name.startsWith('campuspool_qa_') &&
      /^[a-z0-9_]+$/.test(role) && role.startsWith('campuspool_qa_') &&
      name === env.QA_EXPECTED_DB_NAME && role === env.QA_EXPECTED_DB_ROLE &&
      (db.hostname + ':' + (db.port || '5432')) === env.QA_EXPECTED_DB_ENDPOINT &&
      [...db.searchParams].length === 1 && db.searchParams.get('sslmode') === 'verify-full';
  } catch { return false; }
}

function checkNoSendQaConfig(env = process.env) {
  const checks = {
    EXPLICIT_QA_MODE: env.APP_ENV === 'qa' && env.NODE_ENV === 'production' &&
      env.QA_NO_SEND_ENABLED === 'true',
    EXACT_HTTPS_ORIGIN: secureOrigin(env.QA_EXPECTED_ORIGIN) &&
      env.CORS_ALLOWED_ORIGINS === env.QA_EXPECTED_ORIGIN,
    DURABLE_STORAGE_REQUESTED: env.AUTH_OTP_BACKEND === 'postgres' && env.RIDES_BACKEND === 'postgres',
    DEDICATED_TARGET_CONFIGURED: dedicatedDatabase(env),
    TLS_VERIFICATION_REQUIRED: env.OTP_DB_SSL === 'true' &&
      (!isSet(env.NODE_TLS_REJECT_UNAUTHORIZED) || env.NODE_TLS_REJECT_UNAUTHORIZED === '1') &&
      (!isSet(env.PGSSLMODE) || env.PGSSLMODE === 'verify-full'),
    NO_EXTERNAL_DELIVERY: env.EMAIL_PROVIDER === 'disabled' && env.SMS_PROVIDER === 'disabled' &&
      !Object.keys(env).some((key) => credentialPrefix.test(key) && isSet(env[key])),
    NO_LEGACY_AUTH_OR_DEV_OTP: !isSet(env.STAGING_BASIC_AUTH_PASSWORD) &&
      (!isSet(env.ALLOW_DEV_OTP) || env.ALLOW_DEV_OTP === 'false'),
    OPTIONAL_EXTERNAL_FEATURES_OFF: [env.MOBILITY_MATCHING_ENABLED, env.PLACES_AUTOCOMPLETE_ENABLED]
      .every((value) => !isSet(value) || value === 'false') && !isSet(env.GOOGLE_PLACES_API_KEY)
  };
  return {
    status: Object.values(checks).every(Boolean)
      ? 'QA_CONFIGURATION_ONLY_RUNTIME_UNVERIFIED' : 'QA_CONFIGURATION_BLOCKED',
    failed: Object.keys(checks).filter((key) => !checks[key])
  };
}

if (require.main === module) {
  const result = checkNoSendQaConfig();
  console.log(JSON.stringify(result)); // Fixed codes only; no submitted values.
  if (result.failed.length > 0) process.exitCode = 1;
}
module.exports = { checkNoSendQaConfig };
