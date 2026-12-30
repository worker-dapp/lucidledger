// -----------------------------------------------------------------------------
// Deny by default (#153): every route says who may use it, or the server won't start.
//
// This reads the routes from the running Express app, not from the source, so it also sees
// checks applied to a whole router with router.use(). server.js runs it at startup, and
// routePolicies.test.js runs it in CI so a missed route fails there and not in a deploy.
//
// It proves that a rule is present and in the right place. It can't prove the rule is the
// right one, or that a handler keeps a promise made with declarePolicy(). And it sees only
// routes: a handler mounted with app.use('/path', fn) looks like any other middleware, so
// define endpoints with router.get(), .post() and so on.
// -----------------------------------------------------------------------------

const { verifyToken, kioskAuth } = require('../middleware/authMiddleware');

// Every route in the app as { name, handlers }, where handlers are the functions a request
// passes through, in order, starting with those applied to the whole router.
const listRoutes = (app) => {
  const routes = [];
  const walk = (stack, prefix, inherited) => {
    const before = [...inherited];
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          // One address can answer several methods, so take only this method's functions.
          const own = layer.route.stack.filter((l) => !l.method || l.method === method);
          const handlers = [...before, ...own.map((l) => l.handle)];
          routes.push({ name: `${method.toUpperCase()} ${prefix}${layer.route.path}`, handlers });
        }
      } else if (layer.handle.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer), before);
      } else if (layer.regexp?.fast_slash) {
        // Applies to every path. Middleware limited to one path is not counted, because it
        // may not run for the routes that follow.
        before.push(layer.handle);
      }
    }
  };
  walk(app._router?.stack ?? [], '', []);
  return routes;
};

// Express keeps a router's address only as a pattern. This turns it back into text, for the
// error message.
const mountPath = (layer) => layer.regexp.source
  .replace('^', '').replace('\\/?(?=\\/|$)', '').replace(/\\/g, '');

// What is wrong with this route, or null.
const routeProblem = ({ handlers }) => {
  const at = handlers.findIndex((h) => h.policy);
  if (at === -1) return 'does not say who may use it';
  if (at === handlers.length - 1) return 'has its rule after the handler, where it never runs';

  const { policy } = handlers[at];
  if (policy === 'public') return null;

  // The login check has to come first: the rule reads who the caller is.
  const login = policy === 'kiosk' ? kioskAuth : verifyToken;
  if (!handlers.slice(0, at).includes(login)) {
    return `is '${policy}' but does not run ${login.name} first`;
  }
  return null;
};

// Throws, naming every faulty route, or returns how many routes were checked.
const assertRoutesDeclared = (app) => {
  const routes = listRoutes(app);
  // Finding none means this can no longer read the app, such as after an Express upgrade.
  if (!routes.length) throw new Error('Route check found no routes, so it cannot vouch for any. Refusing to start.');

  const problems = routes
    .map((route) => ({ name: route.name, problem: routeProblem(route) }))
    .filter(({ problem }) => problem);
  if (problems.length) {
    throw new Error(
      `${problems.length} route(s) are not safely declared. Refusing to start.\n`
      + problems.map(({ name, problem }) => `  ${name} ${problem}`).join('\n')
      + '\nAdd authorize() or declarePolicy() to the route: see middleware/authorize.js.'
    );
  }
  return routes.length;
};

module.exports = { assertRoutesDeclared, listRoutes };
