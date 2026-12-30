const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { Sequelize } = require('sequelize');

// config/database connects, and exits the process on failure, as soon as it is loaded.
Sequelize.prototype.authenticate = async () => {};
const { verifyToken, verifyAdmin, kioskAuth } = require('../middleware/authMiddleware');
const { authorize, declarePolicy } = require('../middleware/authorize');
const { assertRoutesDeclared, listRoutes } = require('./routePolicies');

const handler = (req, res) => res.end();
const open = () => declarePolicy('public', { reason: 'test' });

// An app with one router at /api/things, set up by the test.
const appWith = (setUp) => {
  const app = express();
  const router = express.Router();
  setUp(router);
  app.use('/api/things', router);
  return app;
};
const refuses = (setUp, pattern) => assert.throws(() => assertRoutesDeclared(appWith(setUp)), pattern);

// This is the CI gate: it runs the startup check on the real app.
test('every route in the app declares who may use it', () => {
  const { app } = require('../app');
  assert.doesNotThrow(() => assertRoutesDeclared(app));

  const names = listRoutes(app).map((r) => r.name);
  for (const name of ['GET /health', 'GET /api/profile-status', 'GET /api/deployed-contracts/:id',
    'POST /api/admin/employers/:id/approve', 'POST /api/presence-events']) {
    assert.ok(names.includes(name), `${name} was not seen by the check`);
  }
});

test('a route with no rule is refused, and named', () => {
  refuses((r) => r.get('/:id', verifyToken, handler), /GET \/api\/things\/:id does not say who may use it/);
});

test('one bad route among good ones is refused', () => {
  refuses((r) => {
    r.get('/', open(), handler);
    r.route('/x').get(open(), handler).delete(verifyToken, handler);
  }, /1 route\(s\)[\s\S]*DELETE \/api\/things\/x/);
});

test('a rule without a login check before it is refused, unless it is public', () => {
  refuses((r) => r.get('/', declarePolicy('scopedList'), handler), /does not run verifyToken first/);
  refuses((r) => r.get('/', declarePolicy('scopedList'), verifyToken, handler), /does not run verifyToken first/);
  assert.strictEqual(assertRoutesDeclared(appWith((r) => r.get('/', open(), handler))), 1);
});

test('a kiosk route needs the kiosk check, not a login', () => {
  refuses((r) => r.post('/', verifyToken, authorize('kiosk'), handler), /does not run kioskAuth first/);
  assert.strictEqual(assertRoutesDeclared(appWith((r) => r.post('/', kioskAuth, authorize('kiosk'), handler))), 1);
});

test('a rule after the handler is refused', () => {
  refuses((r) => r.get('/', verifyToken, handler, authorize('admin')), /after the handler/);
});

test('checks on the whole router count, but only for routes below them', () => {
  assert.strictEqual(assertRoutesDeclared(appWith((r) => {
    r.use(verifyToken, verifyAdmin);
    r.get('/', handler);
  })), 1);
  refuses((r) => { r.get('/', handler); r.use(verifyToken, verifyAdmin); }, /does not say/);
  refuses((r) => { r.use('/other', verifyToken, verifyAdmin); r.get('/', handler); }, /does not say/);
});

test('finding no routes at all is a failure, not a pass', () => {
  assert.throws(() => assertRoutesDeclared(express()), /found no routes/);
});
