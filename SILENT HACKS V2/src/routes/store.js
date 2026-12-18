const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, tx } = require('../db');
const { HttpError, wrap } = require('../lib/http');
const settings = require('../lib/settings');
const coupons = require('../lib/coupons');
const { userView, storeProducts } = require('../lib/shape');
const { signUser, requireUser, optionalUser } = require('../middleware/auth');

const router = express.Router();

const dummyHash = bcrypt.hashSync('not-a-real-password', 10);

const signupSchema = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,24}$/, 'Username must be 3-24 letters, numbers, dots, dashes or underscores.'),
  email: z.string().trim().toLowerCase().max(120).email('Enter a valid email address.'),
  password: z.string().min(6, 'Password needs at least 6 characters.').max(72, 'Password is too long.'),
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(60),
  password: z.string().min(1).max(72),
});

const orderSchema = z.object({
  planId: z.coerce.number().int().positive(),
  coupon: z.string().trim().max(40).optional().default(''),
});

const couponCheckSchema = z.object({
  planId: z.coerce.number().int().positive(),
  code: z.string().trim().min(1).max(40),
});

const topupSchema = z.object({
  ref: z.string().regex(/^SH[A-Z0-9]{4,16}$/).optional(),
  amount: z.coerce.number().int().positive(),
  screenshot: z
    .string()
    .max(2_800_000)
    .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, 'Upload a valid payment screenshot.'),
});

const newId = (prefix) =>
  prefix + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();

router.get('/health', (req, res) => res.json({ ok: true }));

router.get(
  '/bootstrap',
  optionalUser,
  wrap(async (req, res) => {
    const reseller = !!req.user && req.user.reseller_status === 'approved';
    const [all, products, ticker, user] = await Promise.all([
      settings.getAll(),
      storeProducts(reseller),
      query(`select left(username, 1) || '***' as n, product_name as p from orders order by created_at desc limit 8`),
      req.user ? userView(req.user) : null,
    ]);
    res.json({ settings: all, products, ticker: ticker.rows, user });
  })
);

router.get(
  '/products/:id/image',
  wrap(async (req, res) => {
    const { rows } = await query('select img_data from products where id = $1', [Number(req.params.id) || 0]);
    const data = rows[0] && rows[0].img_data;
    const match = data && /^data:(image\/[a-z+]+);base64,(.+)$/.exec(data);
    if (!match) throw new HttpError(404, 'Image not found');
    res.set('Content-Type', match[1]);
    res.set('Cache-Control', 'public, max-age=604800, immutable');
    res.send(Buffer.from(match[2], 'base64'));
  })
);

router.post(
  '/auth/signup',
  wrap(async (req, res) => {
    const body = signupSchema.parse(req.body);
    const hash = await bcrypt.hash(body.password, 10);
    let user;
    try {
      const { rows } = await query(
        `insert into users (username, username_key, email, email_key, password_hash)
         values ($1, $2, $3, $3, $4) returning *`,
        [body.username, body.username.toLowerCase(), body.email, hash]
      );
      user = rows[0];
    } catch (err) {
      if (err.code === '23505') {
        const taken = String(err.constraint || '').includes('email') ? 'That email is already registered.' : 'That username is taken.';
        throw new HttpError(409, taken);
      }
      throw err;
    }
    res.status(201).json({ token: signUser(user.id), user: await userView(user) });
  })
);

router.post(
  '/auth/login',
  wrap(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const { rows } = await query('select * from users where username_key = $1', [body.username.toLowerCase()]);
    const user = rows[0];
    const ok = await bcrypt.compare(body.password, user ? user.password_hash : dummyHash);
    if (!user || !ok) throw new HttpError(401, 'Username or password is incorrect.');
    if (user.banned) throw new HttpError(403, 'This account has been suspended. Contact support.');
    res.json({ token: signUser(user.id), user: await userView(user) });
  })
);

router.get(
  '/me',
  requireUser,
  wrap(async (req, res) => {
    res.json({ user: await userView(req.user) });
  })
);

router.post(
  '/coupons/check',
  requireUser,
  wrap(async (req, res) => {
    const body = couponCheckSchema.parse(req.body);
    const { rows } = await query(
      `select pl.price, pl.reseller_price, p.id as product_id, p.hidden
         from plans pl join products p on p.id = pl.product_id where pl.id = $1`,
      [body.planId]
    );
    const plan = rows[0];
    if (!plan || plan.hidden) throw new HttpError(404, 'Product not found');
    const reseller = req.user.reseller_status === 'approved' && plan.reseller_price > 0 && plan.reseller_price < plan.price;
    const price = reseller ? plan.reseller_price : plan.price;
    const result = await coupons.evaluate({ query }, {
      code: body.code,
      userId: req.user.id,
      productId: plan.product_id,
      price,
      lock: false,
    });
    res.json(result);
  })
);

router.post(
  '/orders',
  requireUser,
  wrap(async (req, res) => {
    const body = orderSchema.parse(req.body);

    const key = await tx(async (c) => {
      const maint = await settings.getOne(c, 'maint');
      if (maint && maint.on) throw new HttpError(503, 'Store is under maintenance');

      const { rows: urows } = await c.query('select * from users where id = $1 for update', [req.user.id]);
      const user = urows[0];
      if (!user || user.banned) throw new HttpError(403, 'This account has been suspended. Contact support.');

      const { rows: prows } = await c.query(
        `select pl.id as plan_id, pl.label, pl.price, pl.reseller_price,
                p.id as product_id, p.name, p.game, p.status, p.hidden
           from plans pl join products p on p.id = pl.product_id where pl.id = $1`,
        [body.planId]
      );
      const plan = prows[0];
      if (!plan || plan.hidden) throw new HttpError(404, 'Product not found');
      if (plan.status === 'down') throw new HttpError(409, 'This product is currently down');

      const isReseller = user.reseller_status === 'approved';
      const unit = isReseller && plan.reseller_price > 0 && plan.reseller_price < plan.price ? plan.reseller_price : plan.price;

      let discount = 0;
      let couponCode = '';
      if (body.coupon) {
        const result = await coupons.evaluate(c, {
          code: body.coupon,
          userId: user.id,
          productId: plan.product_id,
          price: unit,
          lock: true,
        });
        discount = result.discount;
        couponCode = result.code;
      }

      const total = unit - discount;
      if (user.balance < total) throw new HttpError(402, 'Insufficient balance. Fund your wallet first.');

      const { rows: krows } = await c.query(
        `delete from stock_keys where id = (
           select id from stock_keys where plan_id = $1 order by id limit 1 for update skip locked
         ) returning value`,
        [plan.plan_id]
      );
      if (!krows[0]) throw new HttpError(409, 'This option is sold out');
      const value = krows[0].value;

      const label = plan.name + (plan.label ? ' · ' + plan.label : '');
      await c.query('update users set balance = balance - $2, spent = spent + $2 where id = $1', [user.id, total]);
      await c.query('update products set sold = sold + 1 where id = $1', [plan.product_id]);
      if (couponCode) {
        await c.query('update coupons set used = used + 1 where code = $1', [couponCode]);
        await c.query('insert into coupon_uses (code, user_id) values ($1, $2)', [couponCode, user.id]);
      }
      await c.query(
        `insert into orders (id, user_id, username, product_id, product_name, game, plan_label,
                             price, paid, customer_type, coupon, key_value)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [newId('O'), user.id, user.username, plan.product_id, plan.name, plan.game, plan.label,
         plan.price, total, isReseller ? 'reseller' : 'customer', couponCode, value]
      );
      await c.query('insert into transactions (user_id, title, amount) values ($1, $2, $3)', [user.id, 'Bought ' + label, -total]);
      return value;
    });

    const { rows } = await query('select * from users where id = $1', [req.user.id]);
    res.status(201).json({ key, user: await userView(rows[0]) });
  })
);

router.post(
  '/topups',
  requireUser,
  wrap(async (req, res) => {
    const body = topupSchema.parse(req.body);
    const minTop = (await settings.getOne({ query }, 'minTop')) || 500;
    if (body.amount < minTop) throw new HttpError(400, 'Minimum top-up is ₦' + minTop.toLocaleString('en-NG'));
    if (body.amount > 1000000) throw new HttpError(400, 'Maximum top-up is ₦1,000,000');

    const ref = body.ref || newId('SH');
    try {
      await tx(async (c) => {
        await c.query('select id from users where id = $1 for update', [req.user.id]);
        const pending = await c.query(
          `select count(*)::int as n from topup_requests where user_id = $1 and status = 'pending'`,
          [req.user.id]
        );
        if (pending.rows[0].n >= 5) {
          throw new HttpError(429, 'You have too many payments awaiting approval. Please wait for the admin.');
        }
        await c.query(
          'insert into topup_requests (id, user_id, username, amount, screenshot) values ($1, $2, $3, $4, $5)',
          [ref, req.user.id, req.user.username, body.amount, body.screenshot]
        );
        await c.query(
          `insert into transactions (user_id, title, amount, pending, topup_id) values ($1, 'Top-up by transfer', $2, true, $3)`,
          [req.user.id, body.amount, ref]
        );
      });
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'That payment reference was already used. Try again.');
      throw err;
    }
    res.status(201).json({ ref, user: await userView(req.user) });
  })
);

router.post(
  '/reseller/apply',
  requireUser,
  wrap(async (req, res) => {
    const cfg = Object.assign({ thr: 30000, mode: 'funding' }, await settings.getOne({ query }, 'reseller'));
    const view = await userView(req.user);
    if (req.user.reseller_status) throw new HttpError(409, 'You already have a reseller application.');
    const qualifying = cfg.mode === 'balance' ? view.bal : view.funded;
    if (qualifying < cfg.thr) throw new HttpError(400, 'You do not meet the reseller requirement yet.');
    await query(`update users set reseller_status = 'pending', reseller_applied_at = now() where id = $1`, [req.user.id]);
    const { rows } = await query('select * from users where id = $1', [req.user.id]);
    res.json({ user: await userView(rows[0]) });
  })
);

module.exports = router;
