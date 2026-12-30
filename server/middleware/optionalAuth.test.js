const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { generateKeyPairSync } = require('node:crypto');
const jwt = require('jsonwebtoken');

// Real signed tokens checked against a local key server, so nothing in the middleware is faked.
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const key = newKey();
const jwk = { ...key.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' };
const token = ({ signer = key, expiresIn = 60 } = {}) =>
  jwt.sign({}, signer.privateKey, { algorithm: 'ES256', keyid: 'k1', subject: 'did:privy:ann', issuer: 'privy.io', audience: 'app', expiresIn });

let server;
let optionalAuth;
const realWarn = console.warn;
before(async () => {
  console.warn = () => {};
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  Object.assign(process.env, {
    PRIVY_APP_ID: 'app', PRIVY_ISSUER: 'privy.io', PRIVY_APP_SECRET: '',
    PRIVY_JWKS_URL: `http://127.0.0.1:${server.address().port}/`
  });
  ({ optionalAuth } = require('./authMiddleware'));
});
after(() => { console.warn = realWarn; server.close(); });

const run = async (authorization) => {
  const req = { headers: authorization ? { authorization } : {} };
  let continued = false;
  await optionalAuth(req, {}, () => { continued = true; });
  assert.strictEqual(continued, true);
  return req.authSubject ?? null;
};

test('a logged-in caller is identified on public routes', async () => {
  assert.strictEqual(await run(`Bearer ${token()}`), 'did:privy:ann');
});

test('no token, or a bad one, is treated as logged out', async () => {
  assert.strictEqual(await run(), null);
  assert.strictEqual(await run('Bearer junk'), null);
  assert.strictEqual(await run(`Bearer ${token({ signer: newKey() })}`), null);
  assert.strictEqual(await run(`Bearer ${token({ expiresIn: -120 })}`), null);
});
