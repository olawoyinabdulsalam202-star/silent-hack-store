const { HttpError } = require('./http');
const { naira } = require('./shape');

async function evaluate(client, { code, userId, productId, price, lock }) {
  const clean = String(code || '').trim().toUpperCase();
  const { rows } = await client.query(
    `select * from coupons where code = $1${lock ? ' for update' : ''}`,
    [clean]
  );
  const c = rows[0];
  if (!c || !c.active) throw new HttpError(400, 'Invalid coupon code');
  if (c.expires_at && Date.now() > new Date(c.expires_at).getTime()) {
    throw new HttpError(400, 'This coupon has expired');
  }
  if (c.max_uses && c.used >= c.max_uses) throw new HttpError(400, 'This coupon has reached its limit');
  if (c.once_per_user) {
    const used = await client.query('select 1 from coupon_uses where code = $1 and user_id = $2', [c.code, userId]);
    if (used.rowCount) throw new HttpError(400, 'You already used this coupon');
  }
  if (c.min_order && price < c.min_order) {
    throw new HttpError(400, 'Minimum order for this coupon is ' + naira(c.min_order));
  }
  const scope = (c.scope || []).map(Number);
  if (scope.length && !scope.includes(Number(productId))) {
    throw new HttpError(400, 'This coupon does not apply to this product');
  }
  const raw = c.type === 'percent' ? Math.round((price * c.value) / 100) : c.value;
  return { code: c.code, discount: Math.min(price, raw) };
}

module.exports = { evaluate };
