const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');
const { HttpError, wrap } = require('../lib/http');

const bearer = (req) => {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
};

const signUser = (id) =>
  jwt.sign({ sub: String(id), role: 'user' }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

const signAdmin = () =>
  jwt.sign({ role: 'admin' }, config.adminJwtSecret, { expiresIn: `${config.adminSessionHours}h` });

async function loadUser(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (payload.role !== 'user') return null;
  const { rows } = await query('select * from users where id = $1', [payload.sub]);
  return rows[0] || null;
}

const requireUser = wrap(async (req, res, next) => {
  const token = bearer(req);
  if (!token) throw new HttpError(401, 'Please log in.');
  const user = await loadUser(token);
  if (!user) throw new HttpError(401, 'Session expired. Log in again.');
  if (user.banned) throw new HttpError(403, 'This account has been suspended. Contact support.');
  req.user = user;
  next();
});

const optionalUser = wrap(async (req, res, next) => {
  const token = bearer(req);
  if (token) {
    const user = await loadUser(token);
    if (user && !user.banned) req.user = user;
  }
  next();
});

function requireAdmin(req, res, next) {
  const token = bearer(req);
  if (!token) return next(new HttpError(401, 'Admin login required.'));
  try {
    const payload = jwt.verify(token, config.adminJwtSecret, { algorithms: ['HS256'] });
    if (payload.role !== 'admin') throw new Error('role');
    next();
  } catch {
    next(new HttpError(401, 'Admin session expired. Log in again.'));
  }
}

module.exports = { signUser, signAdmin, requireUser, optionalUser, requireAdmin };
