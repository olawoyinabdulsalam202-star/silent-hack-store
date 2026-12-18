require('dotenv').config({ quiet: true });

const need = (key) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing environment variable ${key}`);
  return value;
};

module.exports = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: need('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL !== 'false',
  jwtSecret: need('JWT_SECRET'),
  adminJwtSecret: need('ADMIN_JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  adminSessionHours: Number(process.env.ADMIN_SESSION_HOURS) || 8,
  adminCodeHash: need('ADMIN_CODE_HASH'),
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 0,
};
