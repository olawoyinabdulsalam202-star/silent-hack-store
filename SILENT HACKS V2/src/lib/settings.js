const { query } = require('../db');

const KEYS = ['banner', 'minTop', 'pay', 'drop', 'maint', 'support', 'reseller'];

async function getAll(client) {
  const { rows } = await (client || { query }).query('select key, value from settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

async function getOne(client, key) {
  const { rows } = await client.query('select value from settings where key = $1', [key]);
  return rows[0] ? rows[0].value : null;
}

async function put(client, key, value) {
  await client.query(
    'insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value',
    [key, JSON.stringify(value)]
  );
}

module.exports = { KEYS, getAll, getOne, put };
