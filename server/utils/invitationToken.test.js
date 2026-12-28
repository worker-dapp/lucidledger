const { test } = require('node:test');
const assert = require('node:assert');
const { INVITATION_DAYS, hashToken, createInvitationToken, invitationUrl } = require('./invitationToken');

test('tokens are unique, and only a hash of them is meant for storage', () => {
  const a = createInvitationToken();
  const b = createInvitationToken();
  assert.notStrictEqual(a.token, b.token);
  assert.ok(a.token.length >= 43, '256 bits in base64url');
  assert.notStrictEqual(a.hash, a.token);
  assert.strictEqual(a.hash, hashToken(a.token));
  assert.strictEqual(a.hash.length, 64, 'fits the column');
});

test('an invitation expires after the stated number of days', () => {
  const { expiresAt } = createInvitationToken(0);
  assert.strictEqual(expiresAt.getTime(), INVITATION_DAYS * 86400000);
});

test('a missing or malformed token hashes to something that matches nothing, without throwing', () => {
  for (const bad of [undefined, null, {}, ['x'], 5]) assert.strictEqual(hashToken(bad).length, 64);
});

test('the link uses the configured site and keeps the token in the fragment', () => {
  const prev = { base: process.env.APP_BASE_URL, cors: process.env.CORS_ORIGIN };
  try {
    delete process.env.APP_BASE_URL;
    process.env.CORS_ORIGIN = 'https://a.example, https://b.example';
    assert.strictEqual(invitationUrl('T'), 'https://a.example/mediator-invitation#token=T');
    process.env.APP_BASE_URL = 'https://site.example/';
    const url = new URL(invitationUrl('T'));
    assert.strictEqual(url.origin, 'https://site.example');
    assert.strictEqual(url.search, '', 'a query string would reach server logs');
  } finally {
    for (const [key, value] of [['APP_BASE_URL', prev.base], ['CORS_ORIGIN', prev.cors]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
