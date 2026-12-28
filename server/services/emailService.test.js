const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const { sendMediatorInvitation } = require('./emailService');

const realFetch = global.fetch;
const realError = console.error;
const invite = { to: 'm@x.com', firstName: '<b>Ann</b>', url: 'https://site.example/mediator-invitation#token=T', days: 7 };
const configure = () => { process.env.RESEND_API_KEY = 'key'; process.env.EMAIL_FROM = 'Lucid Ledger <admin@x.com>'; };

afterEach(() => {
  global.fetch = realFetch;
  console.error = realError;
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

test('sends nothing when email is not configured', async () => {
  delete process.env.RESEND_API_KEY;
  global.fetch = () => assert.fail('must not call out');
  assert.deepStrictEqual(await sendMediatorInvitation(invite), { sent: false, reason: 'not_configured' });
});

test('sends the link to the invited address and escapes the name', async () => {
  configure();
  let body;
  global.fetch = async (url, options) => { body = JSON.parse(options.body); return { ok: true }; };
  assert.deepStrictEqual(await sendMediatorInvitation(invite), { sent: true });
  assert.deepStrictEqual(body.to, ['m@x.com']);
  assert.ok(body.text.includes(invite.url));
  assert.ok(body.html.includes(`href="${invite.url}"`));
  assert.ok(!body.html.includes('<b>'), 'a name must not inject markup');
});

test('a refused or failed send is reported, never thrown', async () => {
  configure();
  console.error = () => {};
  global.fetch = async () => ({ ok: false, status: 403, text: async () => 'domain not verified' });
  assert.deepStrictEqual(await sendMediatorInvitation(invite), { sent: false, reason: 'failed' });
  global.fetch = async () => { throw new Error('offline'); };
  assert.deepStrictEqual(await sendMediatorInvitation(invite), { sent: false, reason: 'failed' });
});
