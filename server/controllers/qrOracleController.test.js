const { test, mock, afterEach } = require('node:test');
const assert = require('node:assert');
const { Sequelize } = require('sequelize');

// config/database connects, and exits the process on failure, as soon as it is loaded.
Sequelize.prototype.authenticate = async () => {};
const { sequelize } = require('../config/database');
const {
  DeployedContract, PresenceEvent, OracleVerification, QrToken, Employee
} = require('../models');
const auditLog = require('./auditLogController');

// The controller destructures logAction at load, so it is replaced before requiring it.
auditLog.logAction = () => {};
const QrOracleController = require('./qrOracleController');
const router = require('../routes/qrOracleRoutes');

// Nothing here reaches a database: every model call the paths make is stubbed.
afterEach(() => mock.restoreAll());

const makeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; }
});

// A valid, unused token for a contract with the given employer. Reports whether the
// transaction rolled back, which is what leaves the token usable.
function stubScan(contract) {
  const state = { rolledBack: false };
  mock.method(sequelize, 'transaction', async (work) => {
    try {
      return await work({});
    } catch (error) {
      state.rolledBack = true;
      throw error;
    }
  });
  mock.method(sequelize, 'query', async () => [[{ deployed_contract_id: 10, employee_id: 5 }]]);
  mock.method(DeployedContract, 'findByPk', async () => contract);
  mock.method(QrToken, 'findOne', async () => null);
  mock.method(PresenceEvent, 'findOne', async () => null);
  mock.method(Employee, 'findByPk', async () => ({ first_name: 'Ana', last_name: 'Lee' }));
  state.verification = mock.method(OracleVerification, 'create', async () => ({ id: 1 }));
  state.event = mock.method(PresenceEvent, 'create', async (row) => ({
    ...row, server_timestamp: new Date()
  }));
  return state;
}

const scan = async (kiosk) => {
  const res = makeRes();
  await QrOracleController.submitPresenceEvent({
    kioskDevice: kiosk,
    body: { token: 'abc', client_timestamp: new Date().toISOString() }
  }, res);
  return res;
};

test('a kiosk cannot record a scan for another employer\'s contract', async () => {
  const state = stubScan({ id: 10, employer_id: 1, status: 'active' });
  const res = await scan({ id: 101, employer_id: 2 });

  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.body.code, 'WRONG_EMPLOYER');
  assert.strictEqual(state.verification.mock.callCount(), 0);
  assert.strictEqual(state.event.mock.callCount(), 0);
  assert.strictEqual(state.rolledBack, true, 'the token must stay usable');
});

test('a kiosk records a scan for its own employer\'s contract', async () => {
  // BIGINT ids come back from Postgres as strings, so the types can differ.
  const state = stubScan({ id: 10, employer_id: '1', status: 'active' });
  const res = await scan({ id: 102, employer_id: 1 });

  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(state.event.mock.callCount(), 1);
  assert.strictEqual(state.rolledBack, false);
});

test('reading clock-in history is guarded by the contract named in the query', () => {
  const layer = router.stack.find(
    (l) => l.route?.path === '/presence-events' && l.route.methods.get
  );
  const guard = layer.route.stack.map((l) => l.handle).find((h) => h.policy);

  assert.strictEqual(guard.policy, 'contractParty');
  assert.strictEqual(guard.policyOptions.from, 'query');
  assert.strictEqual(guard.policyOptions.paramName, 'contract_id');
  assert.strictEqual(guard.policyOptions.model, 'DeployedContract');
});
