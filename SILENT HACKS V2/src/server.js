const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const { rateLimit } = require('express-rate-limit');
const { ZodError } = require('zod');
const config = require('./config');
const { HttpError } = require('./lib/http');
const store = require('./routes/store');
const admin = require('./routes/admin');

const app = express();
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(compression());
if (config.corsOrigins.length) app.use(cors({ origin: config.corsOrigins }));

const small = express.json({ limit: '32kb' });
const large = express.json({ limit: '4mb' });
app.use('/api', (req, res, next) => {
  const heavy = (req.method === 'POST' && req.path === '/topups') || req.path.startsWith('/admin/products');
  return (heavy ? large : small)(req, res, next);
});

const limiter = (windowMs, max) =>
  rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests. Slow down and try again shortly.' } });

app.use('/api', limiter(60 * 1000, 300));
app.use('/api/auth', limiter(15 * 60 * 1000, 40));
app.use('/api/admin/login', limiter(15 * 60 * 1000, 10));

app.use('/api/admin', admin);
app.use('/api', store);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir, { index: false }));
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(publicDir, 'silent-vault.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'silentadmin.html')));

app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof ZodError) {
    return res.status(400).json({ error: err.issues[0] ? err.issues[0].message : 'Invalid request' });
  }
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too large. Use a smaller image.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request body' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});

app.listen(config.port, () => console.log(`Silent H4X running on port ${config.port}`));
