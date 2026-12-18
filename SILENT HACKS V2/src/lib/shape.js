const { query } = require('../db');

const ms = (d) => (d ? new Date(d).getTime() : 0);
const naira = (n) => '₦' + Math.round(n).toLocaleString('en-NG');

async function userView(u) {
  const [orders, txs, funded] = await Promise.all([
    query(
      `select id, product_name, plan_label, game, key_value, created_at
         from orders where user_id = $1 order by created_at desc limit 200`,
      [u.id]
    ),
    query(
      `select title, amount, pending, rejected, topup_id, created_at
         from transactions where user_id = $1 order by created_at desc, id desc limit 50`,
      [u.id]
    ),
    query(
      `select coalesce(sum(amount), 0)::bigint as total from transactions
        where user_id = $1 and amount > 0 and not pending and not rejected`,
      [u.id]
    ),
  ]);

  return {
    name: u.username,
    email: u.email,
    bal: u.balance,
    spent: u.spent,
    since: ms(u.created_at),
    rs: u.reseller_status || null,
    funded: funded.rows[0].total,
    keys: orders.rows.map((o) => ({
      id: o.id,
      name: o.product_name + (o.plan_label ? ' · ' + o.plan_label : ''),
      game: o.game,
      at: ms(o.created_at),
      status: 'delivered',
      key: o.key_value,
      reveal: false,
    })),
    txs: txs.rows.map((t) => ({
      title: t.title,
      amt: t.amount,
      at: ms(t.created_at),
      pending: t.pending,
      rej: t.rejected,
      rid: t.topup_id,
    })),
  };
}

const PLAN_SQL = `
  select coalesce(json_agg(json_build_object(
    'id', pl.id, 'label', pl.label, 'price', pl.price, 'rp', pl.reseller_price,
    'stock', (select count(*) from stock_keys k where k.plan_id = pl.id)
  ) order by pl.position, pl.id), '[]'::json)
  from plans pl where pl.product_id = p.id`;

async function storeProducts(isApprovedReseller) {
  const { rows } = await query(
    `select p.id, p.name, p.game, p.description, p.hot, p.in_drop, p.status,
            p.status_message, p.status_eta, p.sold, p.updated_at,
            (${PLAN_SQL}) as plans
       from products p where not p.hidden order by p.id desc`
  );
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    game: p.game,
    desc: p.description,
    img: `/api/products/${p.id}/image?v=${ms(p.updated_at)}`,
    hot: p.hot,
    drop: p.in_drop,
    status: p.status,
    smsg: p.status_message,
    seta: p.status_eta,
    sold: p.sold,
    plans: p.plans.map((pl) => ({
      id: pl.id,
      label: pl.label,
      price: pl.price,
      stock: pl.stock,
      ...(isApprovedReseller && pl.rp > 0 ? { rp: pl.rp } : {}),
    })),
  }));
}

module.exports = { userView, storeProducts, PLAN_SQL, ms, naira };
