const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, tx } = require('../db');
const config = require('../config');
const { HttpError, wrap } = require('../lib/http');
const settings = require('../lib/settings');
const { ms, naira } = require('../lib/shape');
const { signAdmin, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const idParam = (value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
  return id;
};

const planSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  label: z.string().trim().max(40).default(''),
  price: z.coerce.number().int().positive('Enter a price above 0'),
  keys: z.array(z.string().trim().min(1).max(500)).max(5000),
});

const productSchema = z.object({
  name: z.string().trim().min(1, 'Name and game are required').max(120),
  game: z.string().trim().min(1, 'Name and game are required').max(60),
  desc: z.string().trim().max(500).default(''),
  img: z.string().max(2_800_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/).optional(),
  hot: z.boolean().default(false),
  hidden: z.boolean().default(false),
  plans: z.array(planSchema).min(1).max(12),
});

const couponSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,20}$/, 'Code must be 3-20 letters, numbers or dashes'),
  type: z.enum(['percent', 'fixed']),
  value: z.coerce.number().int().positive('Enter an amount above 0'),
  min: z.coerce.number().int().min(0).default(0),
  max: z.coerce.number().int().min(0).default(0),
  expires: z.coerce.number().min(0).default(0),
  once: z.boolean().default(true),
  scope: z.array(z.coerce.number().int().positive()).default([]),
}).refine((c) => c.type !== 'percent' || c.value <= 100, { message: 'Percent must be 1 to 100' });

const settingsSchema = z.object({
  banner: z.string().trim().max(200),
  minTop: z.coerce.number().int().min(1).max(1000000),
  pay: z.object({
    bank: z.string().trim().max(60),
    acct: z.string().trim().max(30),
    name: z.string().trim().max(100),
    wa: z.string().regex(/^\d{5,20}$/, 'Enter a WhatsApp number'),
  }),
  drop: z.object({
    on: z.boolean(),
    t1: z.string().trim().max(60),
    t2: z.string().trim().max(60),
    sub: z.string().trim().max(120),
    btn: z.string().trim().max(40),
  }),
  maint: z.object({
    on: z.boolean(),
    msg: z.string().trim().max(300),
    eta: z.string().trim().max(80),
  }),
  support: z.object({
    wa: z.string().regex(/^\d{0,20}$/),
    channel: z.string().trim().max(300),
    tg: z.string().trim().max(300),
  }),
  reseller: z.object({
    thr: z.coerce.number().int().min(0),
    mode: z.enum(['funding', 'balance']),
  }),
}).partial().strict();

const controlSchema = z.object({
  settings: settingsSchema,
  products: z.array(z.object({
    id: z.coerce.number().int().positive(),
    status: z.enum(['working', 'updating', 'down']),
    smsg: z.string().trim().max(200),
    seta: z.string().trim().max(80),
    drop: z.boolean(),
    plans: z.array(z.object({ id: z.coerce.number().int().positive(), rp: z.coerce.number().int().min(0) })),
  })),
});

router.post(
  '/login',
  wrap(async (req, res) => {
    const code = z.object({ code: z.string().min(1).max(200) }).parse(req.body).code.trim();
    const ok = await bcrypt.compare(code, config.adminCodeHash);
    if (!ok) throw new HttpError(401, 'Invalid access code.');
    res.json({ token: signAdmin(), expiresAt: Date.now() + config.adminSessionHours * 36e5 });
  })
);

router.use(requireAdmin);

const ADMIN_PLANS_SQL = `
  select coalesce(json_agg(json_build_object(
    'id', pl.id, 'label', pl.label, 'price', pl.price, 'rp', pl.reseller_price,
    'keys', (select coalesce(json_agg(k.value order by k.id), '[]'::json) from stock_keys k where k.plan_id = pl.id)
  ) order by pl.position, pl.id), '[]'::json)
  from plans pl where pl.product_id = p.id`;

router.get(
  '/state',
  wrap(async (req, res) => {
    const [products, coupons, topups, orders, users, all] = await Promise.all([
      query(`select p.*, (${ADMIN_PLANS_SQL}) as plans from products p order by p.id desc`),
      query('select * from coupons order by created_at desc'),
      query('select id, user_id, username, amount, status, created_at from topup_requests order by created_at desc limit 500'),
      query('select * from orders order by created_at desc limit 5000'),
      query(`select u.*, (select count(*) from orders o where o.user_id = u.id) as order_count from users u order by u.created_at desc`),
      settings.getAll(),
    ]);

    res.json({
      settings: all,
      products: products.rows.map((p) => ({
        id: p.id,
        name: p.name,
        game: p.game,
        desc: p.description,
        img: `/api/products/${p.id}/image?v=${ms(p.updated_at)}`,
        hot: p.hot,
        hidden: p.hidden,
        drop: p.in_drop,
        status: p.status,
        smsg: p.status_message,
        seta: p.status_eta,
        sold: p.sold,
        plans: p.plans,
      })),
      coupons: coupons.rows.map((c) => ({
        code: c.code,
        type: c.type,
        value: c.value,
        min: c.min_order,
        max: c.max_uses,
        expires: ms(c.expires_at),
        once: c.once_per_user,
        scope: (c.scope || []).map(Number),
        active: c.active,
        used: c.used,
      })),
      requests: topups.rows.map((r) => ({
        id: r.id,
        user: r.user_id,
        name: r.username,
        amt: r.amount,
        status: r.status,
        at: ms(r.created_at),
      })),
      orders: orders.rows.map((o) => ({
        id: o.id,
        n: o.username[0] + '***',
        p: o.product_name,
        plan: o.plan_label,
        user: o.user_id,
        uname: o.username,
        price: o.price,
        paid: o.paid,
        ctype: o.customer_type,
        coupon: o.coupon,
        key: o.key_value,
        at: ms(o.created_at),
      })),
      data: Object.fromEntries(
        users.rows.map((u) => [
          u.id,
          {
            name: u.username,
            email: u.email,
            bal: u.balance,
            spent: u.spent,
            banned: u.banned,
            rs: u.reseller_status || null,
            orders: u.order_count,
            since: ms(u.created_at),
          },
        ])
      ),
    });
  })
);

async function saveProduct(c, id, data) {
  const labels = new Set();
  for (const plan of data.plans) {
    const label = plan.label.toLowerCase();
    if (labels.has(label)) throw new HttpError(400, 'Each duration must be different');
    labels.add(label);
  }

  let productId = id;
  if (id) {
    const { rowCount } = await c.query(
      `update products set name = $2, game = $3, description = $4, hot = $5, hidden = $6,
              img_data = coalesce($7, img_data), updated_at = now() where id = $1`,
      [id, data.name, data.game, data.desc, data.hot, data.hidden, data.img || null]
    );
    if (!rowCount) throw new HttpError(404, 'Product not found');
  } else {
    if (!data.img) throw new HttpError(400, 'Add a product image');
    const { rows } = await c.query(
      `insert into products (name, game, description, hot, hidden, img_data)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [data.name, data.game, data.desc, data.hot, data.hidden, data.img]
    );
    productId = rows[0].id;
  }

  const existing = (await c.query('select id from plans where product_id = $1', [productId])).rows.map((r) => r.id);
  const keep = data.plans.filter((p) => p.id && existing.includes(p.id)).map((p) => p.id);
  await c.query('delete from plans where product_id = $1 and not (id = any($2::bigint[]))', [productId, keep]);

  for (const [position, plan] of data.plans.entries()) {
    let planId = plan.id && existing.includes(plan.id) ? plan.id : null;
    if (planId) {
      await c.query('update plans set label = $2, price = $3, position = $4 where id = $1', [planId, plan.label, plan.price, position]);
    } else {
      const { rows } = await c.query(
        'insert into plans (product_id, label, price, position) values ($1, $2, $3, $4) returning id',
        [productId, plan.label, plan.price, position]
      );
      planId = rows[0].id;
    }
    const keys = [...new Set(plan.keys)];
    await c.query('delete from stock_keys where plan_id = $1 and not (value = any($2::text[]))', [planId, keys]);
    await c.query(
      `insert into stock_keys (plan_id, value)
       select $1, v from unnest($2::text[]) as v
        where not exists (select 1 from orders o where o.product_id = $3 and o.key_value = v)
       on conflict do nothing`,
      [planId, keys, productId]
    );
  }
  return productId;
}

router.post(
  '/products',
  wrap(async (req, res) => {
    const data = productSchema.parse(req.body);
    const id = await tx((c) => saveProduct(c, null, data));
    res.status(201).json({ id });
  })
);

router.put(
  '/products/:id',
  wrap(async (req, res) => {
    const data = productSchema.parse(req.body);
    const id = await tx((c) => saveProduct(c, idParam(req.params.id), data));
    res.json({ id });
  })
);

router.patch(
  '/products/:id',
  wrap(async (req, res) => {
    const { hidden } = z.object({ hidden: z.boolean() }).parse(req.body);
    await query('update products set hidden = $2, updated_at = now() where id = $1', [idParam(req.params.id), hidden]);
    res.json({ ok: true });
  })
);

router.delete(
  '/products/:id',
  wrap(async (req, res) => {
    await query('delete from products where id = $1', [idParam(req.params.id)]);
    res.json({ ok: true });
  })
);

router.put(
  '/settings',
  wrap(async (req, res) => {
    const data = settingsSchema.parse(req.body);
    await tx(async (c) => {
      for (const [key, value] of Object.entries(data)) await settings.put(c, key, value);
    });
    res.json({ ok: true });
  })
);

router.put(
  '/control',
  wrap(async (req, res) => {
    const data = controlSchema.parse(req.body);
    await tx(async (c) => {
      for (const [key, value] of Object.entries(data.settings)) await settings.put(c, key, value);
      for (const p of data.products) {
        await c.query(
          'update products set status = $2, status_message = $3, status_eta = $4, in_drop = $5 where id = $1',
          [p.id, p.status, p.smsg, p.seta, p.drop]
        );
        for (const pl of p.plans) {
          const { rowCount } = await c.query(
            'update plans set reseller_price = $3 where id = $2 and product_id = $1 and ($3 = 0 or $3 < price)',
            [p.id, pl.id, pl.rp]
          );
          if (!rowCount) throw new HttpError(400, 'Reseller price must be lower than the normal price');
        }
      }
    });
    res.json({ ok: true });
  })
);

router.post(
  '/coupons',
  wrap(async (req, res) => {
    const c = couponSchema.parse(req.body);
    try {
      await query(
        `insert into coupons (code, type, value, min_order, max_uses, expires_at, once_per_user, scope)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [c.code, c.type, c.value, c.min, c.max, c.expires ? new Date(c.expires) : null, c.once, c.scope]
      );
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'That code already exists');
      throw err;
    }
    res.status(201).json({ ok: true });
  })
);

router.put(
  '/coupons/:code',
  wrap(async (req, res) => {
    const c = couponSchema.parse(req.body);
    try {
      const { rowCount } = await query(
        `update coupons set code = $2, type = $3, value = $4, min_order = $5, max_uses = $6,
                expires_at = $7, once_per_user = $8, scope = $9 where code = $1`,
        [req.params.code, c.code, c.type, c.value, c.min, c.max, c.expires ? new Date(c.expires) : null, c.once, c.scope]
      );
      if (!rowCount) throw new HttpError(404, 'Coupon not found');
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'That code already exists');
      throw err;
    }
    res.json({ ok: true });
  })
);

router.patch(
  '/coupons/:code',
  wrap(async (req, res) => {
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    await query('update coupons set active = $2 where code = $1', [req.params.code, active]);
    res.json({ ok: true });
  })
);

router.delete(
  '/coupons/:code',
  wrap(async (req, res) => {
    await query('delete from coupons where code = $1', [req.params.code]);
    res.json({ ok: true });
  })
);

router.post(
  '/users/:id/wallet',
  wrap(async (req, res) => {
    const body = z.object({
      amount: z.coerce.number().int().refine((n) => n !== 0, 'Enter an amount'),
      note: z.string().trim().max(120).default(''),
    }).parse(req.body);
    const id = idParam(req.params.id);
    await tx(async (c) => {
      const { rows } = await c.query('select balance from users where id = $1 for update', [id]);
      if (!rows[0]) throw new HttpError(404, 'Customer not found');
      if (rows[0].balance + body.amount < 0) throw new HttpError(400, 'That would make the balance negative');
      await c.query('update users set balance = balance + $2 where id = $1', [id, body.amount]);
      await c.query('insert into transactions (user_id, title, amount) values ($1, $2, $3)', [id, body.note || 'Admin adjustment', body.amount]);
    });
    res.json({ ok: true });
  })
);

router.patch(
  '/users/:id',
  wrap(async (req, res) => {
    const { banned } = z.object({ banned: z.boolean() }).parse(req.body);
    const { rowCount } = await query('update users set banned = $2 where id = $1', [idParam(req.params.id), banned]);
    if (!rowCount) throw new HttpError(404, 'Customer not found');
    res.json({ ok: true });
  })
);

router.put(
  '/users/:id/reseller',
  wrap(async (req, res) => {
    const { status } = z.object({ status: z.enum(['approved', 'suspended', 'revoked']) }).parse(req.body);
    const id = idParam(req.params.id);
    await tx(async (c) => {
      const { rowCount } = await c.query('update users set reseller_status = $2 where id = $1', [id, status]);
      if (!rowCount) throw new HttpError(404, 'Customer not found');
      await c.query('insert into reseller_log (user_id, status) values ($1, $2)', [id, status]);
    });
    res.json({ ok: true });
  })
);

router.get(
  '/topups/:id/shot',
  wrap(async (req, res) => {
    const { rows } = await query('select screenshot from topup_requests where id = $1', [req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'Receipt not found');
    res.json({ shot: rows[0].screenshot });
  })
);

async function decide(id, approve) {
  return tx(async (c) => {
    const { rows } = await c.query(
      `update topup_requests set status = $2, decided_at = now()
        where id = $1 and status = 'pending' returning *`,
      [id, approve ? 'approved' : 'rejected']
    );
    const request = rows[0];
    if (!request) throw new HttpError(409, 'This request was already processed');
    if (approve) {
      await c.query('update users set balance = balance + $2 where id = $1', [request.user_id, request.amount]);
      await c.query(`update transactions set pending = false, title = 'Top-up approved' where topup_id = $1`, [id]);
    } else {
      await c.query(`update transactions set pending = false, rejected = true, title = 'Top-up rejected' where topup_id = $1`, [id]);
    }
    return request;
  });
}

router.post(
  '/topups/:id/approve',
  wrap(async (req, res) => {
    const r = await decide(req.params.id, true);
    res.json({ message: `Approved. ${naira(r.amount)} credited to ${r.username}` });
  })
);

router.post(
  '/topups/:id/reject',
  wrap(async (req, res) => {
    await decide(req.params.id, false);
    res.json({ message: 'Request rejected' });
  })
);

module.exports = router;
