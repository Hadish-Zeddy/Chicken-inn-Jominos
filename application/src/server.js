import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import pg from 'pg';
import { z } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const menu = [
  { id: 'cj-001', name: 'Jominos Signature Chicken', category: 'Chicken', description: 'Crispy golden chicken, house seasoning and a side.', price: 850, emoji: '🍗', popular: true, available: true },
  { id: 'cj-002', name: 'Spicy Fire Wings', category: 'Chicken', description: 'Six wings tossed in our smoky hot sauce.', price: 620, emoji: '🌶️', popular: true, available: true },
  { id: 'cj-003', name: 'Classic Pepperoni Pizza', category: 'Pizza', description: 'Mozzarella, pepperoni and rich tomato sauce.', price: 1150, emoji: '🍕', popular: true, available: true },
  { id: 'cj-004', name: 'BBQ Chicken Pizza', category: 'Pizza', description: 'Grilled chicken, BBQ glaze and red onions.', price: 1350, emoji: '🍕', available: true },
  { id: 'cj-005', name: 'Loaded Jominos Fries', category: 'Sides', description: 'Seasoned fries with cheese and house sauce.', price: 480, emoji: '🍟', available: true },
  { id: 'cj-006', name: 'Vanilla Milkshake', category: 'Drinks', description: 'Creamy vanilla shake, served chilled.', price: 350, emoji: '🥤', available: true }
];
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: true } : undefined, max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 }) : null;
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '32kb' }));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false }));

const orderSchema = z.object({
  customer: z.object({ name: z.string().trim().min(2).max(100), phone: z.string().trim().regex(/^[+0-9 ()-]{9,20}$/), address: z.string().trim().min(8).max(500) }).strict(),
  items: z.array(z.object({ menuItemId: z.string().min(1).max(40), quantity: z.number().int().min(1).max(20) }).strict()).min(1).max(30),
  paymentMethod: z.literal('cash_on_delivery')
}).strict();

// Prometheus instrumentation. Keep route labels templated to avoid high-cardinality metrics.
const requestMetrics = new Map();
const latencyBuckets = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
app.use((req, res, next) => {
  if (req.path === '/metrics') return next();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const route = req.route?.path ? String(req.route.path) : (req.path.startsWith('/api/') ? '/api/unmatched' : 'other');
    const key = JSON.stringify([req.method, route, String(res.statusCode)]);
    const entry = requestMetrics.get(key) || { count: 0, sum: 0, buckets: latencyBuckets.map(() => 0) };
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    entry.count += 1;
    entry.sum += seconds;
    latencyBuckets.forEach((bound, index) => { if (seconds <= bound) entry.buckets[index] += 1; });
    requestMetrics.set(key, entry);
  });
  next();
});
app.get('/metrics', (req, res) => {
  const token = process.env.METRICS_BEARER_TOKEN;
  const supplied = (req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
  if (!token || supplied.length !== token.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
    return res.sendStatus(404);
  }
  const lines = [
    '# HELP chicken_jominos_http_requests_total Total HTTP requests by method, route and status.',
    '# TYPE chicken_jominos_http_requests_total counter',
    '# HELP chicken_jominos_http_request_duration_seconds HTTP request duration in seconds.',
    '# TYPE chicken_jominos_http_request_duration_seconds histogram'
  ];
  for (const [key, metric] of requestMetrics) {
    const [method, route, status] = JSON.parse(key);
    const labels = `method="${method}",route="${route}",status="${status}"`;
    lines.push(`chicken_jominos_http_requests_total{${labels}} ${metric.count}`);
    latencyBuckets.forEach((bound, index) => lines.push(`chicken_jominos_http_request_duration_seconds_bucket{ ${labels},le="${bound}"} ${metric.buckets[index]}`));
    lines.push(`chicken_jominos_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${metric.count}`);
    lines.push(`chicken_jominos_http_request_duration_seconds_sum{${labels}} ${metric.sum}`);
    lines.push(`chicken_jominos_http_request_duration_seconds_count{${labels}} ${metric.count}`);
  }
  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(lines.join('\\n') + '\\n');
});

app.get('/api/health/live', (_req, res) => res.status(200).json({ status: 'ok' }));
app.get('/api/health/ready', async (_req, res) => {
  if (!pool) return res.status(503).json({ status: 'not_ready', reason: 'DATABASE_URL is not configured' });
  try { await pool.query('SELECT 1'); return res.status(200).json({ status: 'ready' }); }
  catch { return res.status(503).json({ status: 'not_ready' }); }
});
app.get('/api/menu', (_req, res) => res.json({ items: menu.filter(item => item.available) }));
app.post('/api/orders', async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Ordering is temporarily unavailable. Please try again shortly.' });
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Please check your delivery details and order items.' });
  const { customer, items, paymentMethod } = parsed.data;
  const quantities = new Map();
  for (const item of items) quantities.set(item.menuItemId, (quantities.get(item.menuItemId) || 0) + item.quantity);
  if ([...quantities.values()].some(q => q > 20)) return res.status(400).json({ error: 'Maximum quantity per menu item is 20.' });
  const selected = [...quantities].map(([id, quantity]) => { const product = menu.find(x => x.id === id && x.available); return product ? { id, name: product.name, unitPrice: product.price, quantity, lineTotal: product.price * quantity } : null; });
  if (selected.some(x => x === null)) return res.status(400).json({ error: 'One or more menu items are unavailable.' });
  const total = selected.reduce((sum, x) => sum + x.lineTotal, 0);
  const orderNumber = `CJ-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const inserted = await client.query('INSERT INTO orders (order_number, customer_name, customer_phone, delivery_address, payment_method, status, total_kes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, order_number, status, total_kes, created_at', [orderNumber, customer.name, customer.phone, customer.address, paymentMethod, 'pending', total]);
    for (const item of selected) await client.query('INSERT INTO order_items (order_id, menu_item_id, item_name, unit_price_kes, quantity, line_total_kes) VALUES ($1,$2,$3,$4,$5,$6)', [inserted.rows[0].id, item.id, item.name, item.unitPrice, item.quantity, item.lineTotal]);
    await client.query('COMMIT');
    return res.status(201).json({ order: { orderNumber: inserted.rows[0].order_number, status: inserted.rows[0].status, totalKes: Number(inserted.rows[0].total_kes) } });
  } catch (error) {
    if (client) { try { await client.query('ROLLBACK'); } catch { /* preserve the original failure */ } }
    console.error('Order persistence failed:', error.message);
    return res.status(500).json({ error: 'We could not save your order. Please try again.' });
  } finally { client?.release(); }
});

// Authentication and role-based operations. Set JWT_SECRET to a strong secret in production.
const jwtSecret = process.env.JWT_SECRET;
const authRequired = (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || !jwtSecret) return res.status(401).json({ error: 'Authentication required.' });
  try { req.user = jwt.verify(token, jwtSecret, { issuer: 'chicken-in-jominos' }); return next(); }
  catch { return res.status(401).json({ error: 'Invalid or expired session.' }); }
};
const allow = (...roles) => (req, res, next) => roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'Insufficient permissions.' });
const notify = async (channel, recipient, template, payload) => {
  if (!pool || !recipient) return;
  await pool.query('INSERT INTO notification_outbox(channel,recipient,template,payload) VALUES($1,$2,$3,$4)', [channel, recipient, template, payload]);
};
app.post('/api/auth/register', async (req, res) => {
  if (!pool || !jwtSecret) return res.status(503).json({ error: 'Authentication is not configured.' });
  const schema=z.object({name:z.string().trim().min(2).max(100),email:z.string().email().max(254),phone:z.string().trim().regex(/^[+0-9 ()-]{9,20}$/),password:z.string().min(12).max(128)});
  const v=schema.safeParse(req.body); if(!v.success) return res.status(400).json({error:'Provide valid details and a password of at least 12 characters.'});
  try { const hash=await bcrypt.hash(v.data.password,12); const r=await pool.query("INSERT INTO users(name,email,phone,password_hash,role) VALUES($1,$2,$3,$4,'customer') RETURNING id,name,email,role",[v.data.name,v.data.email.toLowerCase(),v.data.phone,hash]); const user=r.rows[0]; const token=jwt.sign({sub:user.id,role:user.role,email:user.email},jwtSecret,{expiresIn:'12h',issuer:'chicken-in-jominos'}); return res.status(201).json({user,token}); }
  catch(e){ if(e.code==='23505') return res.status(409).json({error:'An account with this email already exists.'}); return res.status(500).json({error:'Could not create account.'}); }
});
app.post('/api/auth/login', async (req,res)=>{ if(!pool||!jwtSecret)return res.status(503).json({error:'Authentication is not configured.'}); const v=z.object({email:z.string().email(),password:z.string().min(1).max(128)}).safeParse(req.body); if(!v.success)return res.status(400).json({error:'Invalid login details.'}); const r=await pool.query('SELECT id,name,email,role,password_hash FROM users WHERE email=$1',[v.data.email.toLowerCase()]); const u=r.rows[0]; if(!u||!(await bcrypt.compare(v.data.password,u.password_hash)))return res.status(401).json({error:'Email or password is incorrect.'}); const token=jwt.sign({sub:u.id,role:u.role,email:u.email},jwtSecret,{expiresIn:'12h',issuer:'chicken-in-jominos'}); delete u.password_hash; res.json({user:u,token}); });
app.get('/api/auth/me',authRequired,async(req,res)=>{const r=await pool.query('SELECT id,name,email,phone,role FROM users WHERE id=$1',[req.user.sub]); if(!r.rowCount)return res.status(404).json({error:'Account not found.'});res.json({user:r.rows[0]});});

// Customer order history and operational administration.
app.get('/api/customer/orders',authRequired,allow('customer','admin'),async(req,res)=>{const r=await pool.query('SELECT id,order_number,status,total_kes,payment_status,delivery_status,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.sub]);res.json({orders:r.rows});});
app.get('/api/admin/orders',authRequired,allow('admin'),async(_req,res)=>{const r=await pool.query('SELECT o.*,u.name AS courier_name FROM orders o LEFT JOIN users u ON u.id=o.courier_id ORDER BY o.created_at DESC LIMIT 200');res.json({orders:r.rows});});
app.patch('/api/admin/orders/:id/status',authRequired,allow('admin'),async(req,res)=>{const v=z.object({status:z.enum(['confirmed','preparing','ready','completed','cancelled'])}).safeParse(req.body);if(!v.success)return res.status(400).json({error:'Invalid order status.'});const r=await pool.query('UPDATE orders SET status=$1 WHERE id=$2 RETURNING id,order_number,status',[v.data.status,Number(req.params.id)]);if(!r.rowCount)return res.status(404).json({error:'Order not found.'});res.json({order:r.rows[0]});});
app.get('/api/admin/inventory',authRequired,allow('admin'),async(_req,res)=>{const r=await pool.query('SELECT * FROM inventory ORDER BY item_name');res.json({items:r.rows});});
app.put('/api/admin/inventory/:menuItemId',authRequired,allow('admin'),async(req,res)=>{const v=z.object({itemName:z.string().min(2).max(120),stockQuantity:z.number().int().min(0),lowStockThreshold:z.number().int().min(0).default(5)}).safeParse(req.body);if(!v.success)return res.status(400).json({error:'Invalid stock values.'});const r=await pool.query('INSERT INTO inventory(menu_item_id,item_name,stock_quantity,low_stock_threshold) VALUES($1,$2,$3,$4) ON CONFLICT(menu_item_id) DO UPDATE SET item_name=EXCLUDED.item_name,stock_quantity=EXCLUDED.stock_quantity,low_stock_threshold=EXCLUDED.low_stock_threshold,updated_at=now() RETURNING *',[req.params.menuItemId,v.data.itemName,v.data.stockQuantity,v.data.lowStockThreshold]);res.json({item:r.rows[0]});});
app.get('/api/courier/jobs',authRequired,allow('courier'),async(req,res)=>{const r=await pool.query("SELECT id,order_number,customer_name,customer_phone,delivery_address,total_kes,delivery_status FROM orders WHERE courier_id=$1 AND delivery_status IN ('assigned','picked_up','en_route') ORDER BY created_at",[req.user.sub]);res.json({jobs:r.rows});});
app.patch('/api/courier/jobs/:id/status',authRequired,allow('courier'),async(req,res)=>{const v=z.object({status:z.enum(['picked_up','en_route','delivered'])}).safeParse(req.body);if(!v.success)return res.status(400).json({error:'Invalid delivery status.'});const r=await pool.query('UPDATE orders SET delivery_status=$1,status=CASE WHEN $1=\'delivered\' THEN \'completed\' ELSE status END WHERE id=$2 AND courier_id=$3 RETURNING id,order_number,delivery_status',[v.data.status,req.params.id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'Assigned delivery not found.'});res.json({job:r.rows[0]});});
app.post('/api/admin/orders/:id/assign-courier',authRequired,allow('admin'),async(req,res)=>{const v=z.object({courierId:z.string().uuid()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:'Invalid courier.'});const c=await pool.query("SELECT id FROM users WHERE id=$1 AND role='courier'",[v.data.courierId]);if(!c.rowCount)return res.status(404).json({error:'Courier account not found.'});const r=await pool.query("UPDATE orders SET courier_id=$1,delivery_status='assigned' WHERE id=$2 RETURNING id,order_number,delivery_status",[v.data.courierId,Number(req.params.id)]);if(!r.rowCount)return res.status(404).json({error:'Order not found.'});res.json({order:r.rows[0]});});

// Safaricom Daraja STK Push. Credentials and callback URL must be configured server-side.
app.post('/api/payments/daraja/stk-push',authRequired,allow('customer'),async(req,res)=>{
  if(!pool)return res.status(503).json({error:'Payments unavailable.'});const v=z.object({orderId:z.coerce.number().int().positive(),phone:z.string().regex(/^254[17][0-9]{8}$/)}).safeParse(req.body);if(!v.success)return res.status(400).json({error:'Use a valid 2547XXXXXXXX or 2541XXXXXXXX phone number.'});
  const o=await pool.query('SELECT id,total_kes FROM orders WHERE id=$1 AND customer_id=$2',[v.data.orderId,req.user.sub]);if(!o.rowCount)return res.status(404).json({error:'Order not found.'});
  const required=['DARAJA_CONSUMER_KEY','DARAJA_CONSUMER_SECRET','DARAJA_SHORTCODE','DARAJA_PASSKEY','DARAJA_CALLBACK_URL'];if(required.some(k=>!process.env[k]))return res.status(503).json({error:'Daraja payment configuration is incomplete.'});
  try{const base=process.env.DARAJA_BASE_URL||'https://sandbox.safaricom.co.ke';const auth=Buffer.from(`${process.env.DARAJA_CONSUMER_KEY}:${process.env.DARAJA_CONSUMER_SECRET}`).toString('base64');const tr=await fetch(`${base}/oauth/v1/generate?grant_type=client_credentials`,{headers:{Authorization:`Basic ${auth}`}});if(!tr.ok)throw new Error('Daraja authentication failed');const {access_token}=await tr.json();const stamp=new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14);const password=Buffer.from(`${process.env.DARAJA_SHORTCODE}${process.env.DARAJA_PASSKEY}${stamp}`).toString('base64');const response=await fetch(`${base}/mpesa/stkpush/v1/processrequest`,{method:'POST',headers:{Authorization:`Bearer ${access_token}`,'Content-Type':'application/json'},body:JSON.stringify({BusinessShortCode:process.env.DARAJA_SHORTCODE,Password:password,Timestamp:stamp,TransactionType:'CustomerPayBillOnline',Amount:Math.ceil(Number(o.rows[0].total_kes)),PartyA:v.data.phone,PartyB:process.env.DARAJA_SHORTCODE,PhoneNumber:v.data.phone,CallBackURL:process.env.DARAJA_CALLBACK_URL,AccountReference:`CJ-${o.rows[0].id}`,TransactionDesc:'Chicken-in Jominos order'})});const data=await response.json();if(!response.ok||data.ResponseCode!=='0')return res.status(502).json({error:'Payment request was not accepted.'});await pool.query("UPDATE orders SET payment_method='mpesa',payment_status='processing',payment_reference=$1 WHERE id=$2",[data.CheckoutRequestID,o.rows[0].id]);res.status(202).json({message:'STK push sent. Complete payment on your phone.',checkoutRequestId:data.CheckoutRequestID});}catch(e){console.error('Daraja request failed',e.message);res.status(502).json({error:'Could not initiate payment.'});}
});
app.post('/api/payments/daraja/callback',async(req,res)=>{const cb=req.body?.Body?.stkCallback;if(!cb?.CheckoutRequestID)return res.status(400).json({ResultCode:1,ResultDesc:'Invalid callback'});const success=cb.ResultCode===0;const metadata=cb.CallbackMetadata?.Item||[];const receipt=metadata.find(x=>x.Name==='MpesaReceiptNumber')?.Value||null;const amount=metadata.find(x=>x.Name==='Amount')?.Value||0;try{const r=await pool.query('UPDATE orders SET payment_status=$1,payment_reference=COALESCE($2,payment_reference) WHERE payment_reference=$3 RETURNING id',[success?'paid':'failed',receipt,cb.CheckoutRequestID]);if(r.rowCount)await pool.query('INSERT INTO payment_events(order_id,provider,provider_reference,status,amount_kes,payload) VALUES($1,\'daraja\',$2,$3,$4,$5) ON CONFLICT(provider_reference) DO NOTHING',[r.rows[0].id,receipt||cb.CheckoutRequestID,success?'paid':'failed',amount,cb]);return res.json({ResultCode:0,ResultDesc:'Accepted'});}catch(e){console.error('Payment callback failed',e.message);return res.status(500).json({ResultCode:1,ResultDesc:'Retry'});}});

// Outbox worker: deploy as a separate worker process/queue consumer in production.
app.post('/api/internal/notifications/process',async(req,res)=>{const secret=process.env.NOTIFICATION_WORKER_TOKEN;if(!secret||req.headers['x-worker-token']!==secret)return res.sendStatus(401);const r=await pool.query("SELECT * FROM notification_outbox WHERE status='pending' ORDER BY id LIMIT 25 FOR UPDATE SKIP LOCKED");let sent=0;for(const n of r.rows){try{if(n.channel==='email'&&process.env.RESEND_API_KEY){const resp=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.EMAIL_FROM,to:n.recipient,subject:n.template,text:JSON.stringify(n.payload)})});if(!resp.ok)throw new Error('Email provider rejected request');}else if(n.channel==='sms'&&process.env.AT_API_KEY){const resp=await fetch('https://api.africastalking.com/version1/messaging',{method:'POST',headers:{apiKey:process.env.AT_API_KEY,'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},body:new URLSearchParams({username:process.env.AT_USERNAME||'sandbox',to:n.recipient,message:`${n.template} ${JSON.stringify(n.payload)}`,from:process.env.AT_SENDER_ID||''})});if(!resp.ok)throw new Error('SMS provider rejected request');}else throw new Error('Notification provider not configured');await pool.query("UPDATE notification_outbox SET status='sent',attempts=attempts+1 WHERE id=$1",[n.id]);sent++;}catch(e){await pool.query("UPDATE notification_outbox SET status='failed',attempts=attempts+1 WHERE id=$1",[n.id]);console.error('Notification delivery failed',e.message);}}res.json({processed:r.rowCount,sent});});

app.use(express.static(path.resolve(__dirname, '../public'), { maxAge: '5m', index: false }));
app.use(express.static(path.resolve(__dirname, '../dist'), { maxAge: '1h', index: false }));
app.get('*splat', (_req, res) => res.sendFile(path.resolve(__dirname, '../dist/index.html')));
app.use((err, _req, res, _next) => { if (err instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON request.' }); return res.status(500).json({ error: 'Unexpected server error.' }); });

if (process.env.NODE_ENV !== 'test') app.listen(port, '0.0.0.0', () => console.log(`Chicken-in Jominos listening on ${port}`));
export { app, orderSchema, menu };
