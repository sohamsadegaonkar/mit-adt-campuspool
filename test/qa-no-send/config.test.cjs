'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkNoSendQaConfig } = require('../../scripts/check-no-send-qa-config');

const fixture = {
  APP_ENV: 'qa', NODE_ENV: 'production', QA_NO_SEND_ENABLED: 'true',
  QA_EXPECTED_ORIGIN: 'https://qa.example.test', CORS_ALLOWED_ORIGINS: 'https://qa.example.test',
  AUTH_OTP_BACKEND: 'postgres', RIDES_BACKEND: 'postgres', OTP_DB_SSL: 'true',
  QA_EXPECTED_DB_NAME: 'campuspool_qa_fixture', QA_EXPECTED_DB_ROLE: 'campuspool_qa_runner',
  QA_EXPECTED_DB_ENDPOINT: 'store.example.test:5432',
  OTP_DATABASE_URL: 'postgres://campuspool_qa_runner:fixture@store.example.test/campuspool_qa_fixture?sslmode=verify-full',
  EMAIL_PROVIDER: 'disabled', SMS_PROVIDER: 'disabled'
};

test('synthetic configuration passes without claiming runtime verification', () => {
  assert.deepEqual(checkNoSendQaConfig(fixture), {
    status: 'QA_CONFIGURATION_ONLY_RUNTIME_UNVERIFIED', failed: []
  });
});

const negative = [
  ['default off', { QA_NO_SEND_ENABLED: undefined }, 'EXPLICIT_QA_MODE'],
  ['ordinary staging', { APP_ENV: 'staging' }, 'EXPLICIT_QA_MODE'],
  ['production', { APP_ENV: 'production' }, 'EXPLICIT_QA_MODE'],
  ['mixed origin', { CORS_ALLOWED_ORIGINS: 'https://qa.example.test,https://another.example.test' }, 'EXACT_HTTPS_ORIGIN'],
  ['cleartext origin', { QA_EXPECTED_ORIGIN: 'http://qa.example.test', CORS_ALLOWED_ORIGINS: 'http://qa.example.test' }, 'EXACT_HTTPS_ORIGIN'],
  ['lookalike origin with user info', { QA_EXPECTED_ORIGIN: 'https://a@qa.example.test', CORS_ALLOWED_ORIGINS: 'https://a@qa.example.test' }, 'EXACT_HTTPS_ORIGIN'],
  ['ephemeral ride store', { RIDES_BACKEND: 'sqlite' }, 'DURABLE_STORAGE_REQUESTED'],
  ['wrong endpoint', { QA_EXPECTED_DB_ENDPOINT: 'other.example.test:5432' }, 'DEDICATED_TARGET_CONFIGURED'],
  ['wrong database', { QA_EXPECTED_DB_NAME: 'campuspool_qa_other' }, 'DEDICATED_TARGET_CONFIGURED'],
  ['wrong role', { QA_EXPECTED_DB_ROLE: 'campuspool_qa_other' }, 'DEDICATED_TARGET_CONFIGURED'],
  ['unexpected connection parameter', { OTP_DATABASE_URL: fixture.OTP_DATABASE_URL + '&sslcert=unexpected' }, 'DEDICATED_TARGET_CONFIGURED'],
  ['weaker database TLS', { OTP_DATABASE_URL: fixture.OTP_DATABASE_URL.replace('verify-full', 'require') }, 'DEDICATED_TARGET_CONFIGURED'],
  ['disabled certificate validation', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }, 'TLS_VERIFICATION_REQUIRED'],
  ['dev OTP state', { ALLOW_DEV_OTP: 'true' }, 'NO_LEGACY_AUTH_OR_DEV_OTP'],
  ['legacy gate accidentally present', { STAGING_BASIC_AUTH_PASSWORD: 'fixture' }, 'NO_LEGACY_AUTH_OR_DEV_OTP'],
  ['implicit email fallback', { EMAIL_PROVIDER: undefined }, 'NO_EXTERNAL_DELIVERY'],
  ['real transport configured', { SMS_PROVIDER: 'twilio_verify' }, 'NO_EXTERNAL_DELIVERY'],
  ['delivery credential despite disabled transport', { RESEND_API_KEY: 'fixture' }, 'NO_EXTERNAL_DELIVERY'],
  ['places calls enabled', { PLACES_AUTOCOMPLETE_ENABLED: 'true' }, 'OPTIONAL_EXTERNAL_FEATURES_OFF']
];
for (const [name, patch, code] of negative) {
  test('rejects ' + name, () => {
    const actual = checkNoSendQaConfig({ ...fixture, ...patch });
    assert.equal(actual.status, 'QA_CONFIGURATION_BLOCKED');
    assert.ok(actual.failed.includes(code));
    assert.doesNotMatch(JSON.stringify(actual), /fixture|store\.example|qa\.example/);
  });
}
