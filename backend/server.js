require('dotenv').config();
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const multer = require('multer');
const fs = require('fs/promises');
const path = require('path');
const { randomBytes, timingSafeEqual } = require('crypto');
const db = require('./config/db');
const logAction = require('./middleware/auditLogger');

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'mrhungry_dev_secret_change_me';
const XENDIT_SECRET_KEY = process.env.XENDIT_SECRET_KEY || '';
const XENDIT_CALLBACK_TOKEN = process.env.XENDIT_CALLBACK_TOKEN || '';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:4200';

function xenditHeaders() {
  const encoded = Buffer.from(`${XENDIT_SECRET_KEY}:`).toString('base64');
  return {
    Authorization: `Basic ${encoded}`,
    'Content-Type': 'application/json',
  };
}

const uploadDirectory = path.join(__dirname, 'uploads');
const imageExtensions = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const productImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(_req, file, callback) {
    if (!Object.hasOwn(imageExtensions, file.mimetype)) {
      callback(new Error('Upload a JPEG, PNG, or WebP image.'));
      return;
    }
    callback(null, true);
  },
});

app.use(cors({
  origin: (origin, callback) => {
    callback(
      null,
      !origin ||
        /^https?:\/\/localhost(?::\d+)?$/i.test(origin) ||
        origin === 'https://mr-hungry.pages.dev' ||
        origin.endsWith('.mr-hungry.pages.dev')
    );
  },
}));
app.use(express.json());
app.use('/uploads', express.static(uploadDirectory, { index: false, maxAge: '1d' }));

function parseProductImage(req, res, next) {
  productImageUpload.single('image')(req, res, (error) => {
    if (!error) {
      next();
      return;
    }
    const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 400).json({
      message: tooLarge ? 'Images must be 5 MB or smaller.' : error.message,
    });
  });
}

function hasValidImageSignature(file) {
  const buffer = file.buffer;
  if (file.mimetype === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (file.mimetype === 'image/png') {
    return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return (
    file.mimetype === 'image/webp' &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  );
}

async function saveProductImage(file) {
  if (!file) return null;
  if (!hasValidImageSignature(file)) {
    const error = new Error('The uploaded file is not a valid JPEG, PNG, or WebP image.');
    error.statusCode = 400;
    throw error;
  }
  await fs.mkdir(uploadDirectory, { recursive: true });
  const filename = `${randomBytes(16).toString('hex')}${imageExtensions[file.mimetype]}`;
  await fs.writeFile(path.join(uploadDirectory, filename), file.buffer, { flag: 'wx' });
  return `/uploads/${filename}`;
}

async function removeProductImage(imageUrl) {
  const match = /^\/uploads\/([a-f0-9]{32}\.(?:jpg|png|webp))$/.exec(imageUrl || '');
  if (!match) return;
  try {
    await fs.unlink(path.join(uploadDirectory, match[1]));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Supports both mysql2/promise pools and callback pools
const query = async (sql, params = []) => {
  if (typeof db.promise === 'function') {
    const [rows] = await db.promise().query(sql, params);
    return rows;
  }
  const [rows] = await db.query(sql, params);
  return rows;
};

function parsePointsValue(value, defaultValue = 0) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const points = Number(value);
  return Number.isInteger(points) && points >= 0 ? points : null;
}

async function settleLoyaltyPoints(connection, order, userId, ipAddress = null) {
  const phoneNumber = String(order.customer_phone || '').trim();
  if (!phoneNumber) return;

  const pointsEarned = Number(order.points_earned) || 0;
  const pointsRedeemed = Number(order.points_redeemed) || 0;
  await connection.execute(
    `INSERT INTO loyalty_accounts
       (phone_number, points_balance, total_earned, total_redeemed, total_orders)
     VALUES (?, GREATEST(0, 0 - ?) + ?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE
       points_balance = GREATEST(0, points_balance - ?) + ?,
       total_earned = total_earned + ?,
       total_redeemed = total_redeemed + ?,
       total_orders = total_orders + 1`,
    [
      phoneNumber,
      pointsRedeemed,
      pointsEarned,
      pointsEarned,
      pointsRedeemed,
      pointsRedeemed,
      pointsEarned,
      pointsEarned,
      pointsRedeemed,
    ]
  );
  await connection.execute(
    'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)',
    [
      userId || null,
      'LOYALTY_POINTS_SETTLED',
      `Settled ${pointsEarned} points earned and ${pointsRedeemed} points redeemed for order ${order.order_number}`,
      ipAddress,
    ]
  );
}

function normalizeDiningOption(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'takeout' || normalized === 'take-out' || normalized === 'take out') {
    return 'Takeout';
  }
  return 'Dine In';
}

function parseStrictDiningOption(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'takeout' || normalized === 'take-out' || normalized === 'take out') {
    return 'Takeout';
  }
  if (normalized === 'dine in' || normalized === 'dine-in') {
    return 'Dine In';
  }
  return null;
}

async function getDiningSelectSql() {
  const cols = await query('SHOW COLUMNS FROM orders');
  const names = new Set(cols.map((c) => c.Field));
  if (names.has('order_type') && names.has('dining_option')) {
    return "COALESCE(NULLIF(TRIM(dining_option), ''), NULLIF(TRIM(order_type), ''), 'Dine In') AS dining_option,";
  }
  if (names.has('order_type')) return "COALESCE(NULLIF(TRIM(order_type), ''), 'Dine In') AS dining_option,";
  if (names.has('dining_option')) return "COALESCE(NULLIF(TRIM(dining_option), ''), 'Dine In') AS dining_option,";
  return "'Dine In' AS dining_option,";
}

function authorizeRoles(allowedRoles, forbiddenMessage) {
  return async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }

    try {
      const userId = Number(decoded.user_id ?? decoded.id ?? 0);
      const users = await query(
        'SELECT user_id, username, role, is_active FROM users WHERE user_id = ?',
        [userId]
      );

      if (!users.length || !Number(users[0].is_active)) {
        return res.status(403).json({
          code: 'ACCOUNT_INACTIVE',
          message: 'Your account has been deactivated.',
        });
      }

      if (!allowedRoles.includes(users[0].role)) {
        return res.status(403).json({ message: forbiddenMessage });
      }

      req.user = users[0];
      return next();
    } catch (err) {
      console.error('Auth verification error:', err);
      return res.status(500).json({ message: 'Failed to verify user session.' });
    }
  };
}

const requireAdmin = authorizeRoles(['Admin'], 'Admin access required');
const requireCashier = authorizeRoles(['Cashier'], 'Cashier access required');
const requireCashierOrAdmin = authorizeRoles(['Admin', 'Cashier'], 'Staff access required');
const requireKitchenStaff = authorizeRoles(['Admin', 'Cashier', 'Kitchen'], 'Kitchen staff access required');

const orderRequestWindowMs = 60_000;
const orderRequestLimit = 5;
const orderRequestsByIp = new Map();

function limitOrderRequests(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const activeRequests = (orderRequestsByIp.get(key) || [])
    .filter((timestamp) => now - timestamp < orderRequestWindowMs);

  if (activeRequests.length >= orderRequestLimit) {
    const retryAfter = Math.max(1, Math.ceil((activeRequests[0] + orderRequestWindowMs - now) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ message: 'Too many orders. Please wait a moment before trying again.' });
  }

  activeRequests.push(now);
  orderRequestsByIp.set(key, activeRequests);

  if (orderRequestsByIp.size > 10_000) {
    for (const [address, timestamps] of orderRequestsByIp) {
      if (!timestamps.some((timestamp) => now - timestamp < orderRequestWindowMs)) {
        orderRequestsByIp.delete(address);
      }
    }
  }

  next();
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    const users = await query(
      'SELECT user_id, username, password_hash, role, is_active FROM users WHERE username = ?',
      [username]
    );
    if (!users.length) {
      return res.status(401).json({ message: 'Invalid username or password.' });
    }

    const user = users[0];

    if (!Number(user.is_active)) {
      return res.status(403).json({
        message: 'This account is inactive. Please contact an administrator.',
      });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ message: 'Invalid username or password' });
    }

    const token = jwt.sign(
      { user_id: user.user_id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: '8h' }
    );

    await logAction(user.user_id, 'USER_LOGIN', `User ${user.username} logged in`, req.ip);

    return res.json({
      token,
      user: {
        user_id: user.user_id,
        username: user.username,
        full_name: user.full_name,
        role: user.role,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'Server error during login' });
  }
});

app.get('/api/menu', async (_req, res) => {
  try {
    const products = await query(`
      SELECT p.product_id, p.product_name, p.description, p.price, p.image_url,
             p.is_available, p.is_archived, COALESCE(p.points_earned, 0) AS points_earned,
             COALESCE(p.points_required, 0) AS points_required, c.category_name
      FROM products p
      LEFT JOIN categories c ON c.category_id = p.category_id
      WHERE p.is_archived = 0
      ORDER BY c.category_name, p.product_name
    `);
    return res.json(products);
  } catch (err) {
    console.error('Menu fetch error:', err);
    return res.status(500).json({ message: 'Failed to load menu items' });
  }
});

app.get('/api/loyalty/:phone', async (req, res) => {
  const phoneNumber = String(req.params.phone || '').trim();
  if (!phoneNumber) {
    return res.status(400).json({ message: 'Enter a valid phone number.' });
  }
  try {
    const [account] = await query(
      `SELECT phone_number, points_balance, total_earned, total_redeemed, total_orders
       FROM loyalty_accounts WHERE phone_number = ?`,
      [phoneNumber]
    );
    return res.json(account || {
      phone_number: phoneNumber,
      points_balance: 0,
      total_earned: 0,
      total_redeemed: 0,
      total_orders: 0,
    });
  } catch (err) {
    console.error('Loyalty account fetch error:', err);
    return res.status(500).json({ message: 'Failed to retrieve loyalty account.' });
  }
});

app.post('/api/orders', limitOrderRequests, async (req, res) => {
  const { items, dining_option, order_type } = req.body;
  const diningOption = normalizeDiningOption(dining_option ?? order_type);

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'Select at least one menu item.' });
  }
  if (items.length > 50) {
    return res.status(400).json({ message: 'An order can contain at most 50 menu item entries.' });
  }

  const orderLines = new Map();
  for (const item of items) {
    const productId = Number(item?.product_id);
    const quantity = Number(item?.quantity);
    const redeemedQty = Number(item?.redeemed_qty ?? 0);
    if (
      !Number.isInteger(productId) ||
      productId <= 0 ||
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      quantity > 99 ||
      !Number.isInteger(redeemedQty) ||
      redeemedQty < 0 ||
      redeemedQty > quantity
    ) {
      return res.status(400).json({ message: 'Order items must have a valid product and quantity.' });
    }
    const line = orderLines.get(productId) || { quantity: 0, redeemed_qty: 0 };
    line.quantity += quantity;
    line.redeemed_qty += redeemedQty;
    orderLines.set(productId, line);
  }
  if ([...orderLines.values()].some((line) => line.quantity > 99 || line.redeemed_qty > line.quantity)) {
    return res.status(400).json({ message: 'Maximum quantity per menu item is 99.' });
  }

  const customerPhoneInput = req.body.customer_phone;
  if (customerPhoneInput !== undefined && customerPhoneInput !== null && typeof customerPhoneInput !== 'string') {
    return res.status(400).json({ message: 'Enter a valid customer phone number.' });
  }
  const customerPhone = typeof customerPhoneInput === 'string' ? customerPhoneInput.trim() || null : null;

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orderColsRows] = await connection.execute('SHOW COLUMNS FROM orders');
    const orderCols = new Set(orderColsRows.map((c) => c.Field));

    const productIds = [...orderLines.keys()];
    const placeholders = productIds.map(() => '?').join(', ');
    const [products] = await connection.execute(
      `SELECT product_id, product_name, price, points_earned, points_required FROM products
       WHERE is_available = 1 AND product_id IN (${placeholders}) FOR UPDATE`,
      productIds
    );
    if (products.length !== productIds.length) {
      await connection.rollback();
      return res.status(409).json({ message: 'One or more selected items are no longer available. Refresh the menu.' });
    }

    let subtotalCents = 0;
    let redeemedDiscountCents = 0;
    let pointsEarned = 0;
    let pointsRedeemed = 0;
    for (const product of products) {
      const line = orderLines.get(product.product_id);
      const unitPriceCents = Math.round(Number(product.price) * 100);
      const pointsPerProduct = Number(product.points_earned) || 0;
      const pointsPerRedemption = Number(product.points_required) || 0;
      subtotalCents += unitPriceCents * line.quantity;
      redeemedDiscountCents += unitPriceCents * line.redeemed_qty;
      pointsEarned += (line.quantity - line.redeemed_qty) * pointsPerProduct;
      pointsRedeemed += line.redeemed_qty * pointsPerRedemption;
    }

    if (pointsRedeemed > 0) {
      const [loyaltyAccounts] = await connection.execute(
        'SELECT points_balance FROM loyalty_accounts WHERE phone_number = ? FOR UPDATE',
        [customerPhone || '']
      );
      if (!customerPhone || !loyaltyAccounts.length || Number(loyaltyAccounts[0].points_balance) < pointsRedeemed) {
        await connection.rollback();
        return res.status(400).json({ message: 'Insufficient Hungry Points balance.' });
      }
    }

    const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const redeemedDiscount = redeemedDiscountCents / 100;
    const insertCols = [
      'order_number',
      'total_amount',
      'subtotal',
      'discount_type',
      'discount_amount',
      'status',
      'payment_status',
      'customer_phone',
      'points_earned',
      'points_redeemed',
    ];
    const insertVals = [
      orderNumber,
      0.00,
      0.00,
      redeemedDiscountCents > 0 ? 'Hungry Points Redemption' : 'None',
      redeemedDiscount,
      'Pending Payment',
      'Unpaid',
      customerPhone,
      pointsEarned,
      pointsRedeemed,
    ];

    if (orderCols.has('order_type')) {
      insertCols.push('order_type');
      insertVals.push(diningOption);
    }
    if (orderCols.has('dining_option')) {
      insertCols.push('dining_option');
      insertVals.push(diningOption);
    }

    const [orderResult] = await connection.execute(
      `INSERT INTO orders (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`,
      insertVals
    );

    for (const product of products) {
      const line = orderLines.get(product.product_id);
      const { quantity, redeemed_qty: redeemedQty } = line;
      const unitPrice = Number(product.price);
      const unitPriceCents = Math.round(unitPrice * 100);
      const subtotal = (unitPriceCents * quantity) / 100;
      await connection.execute(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price, subtotal, redeemed_qty)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [orderResult.insertId, product.product_id, quantity, unitPriceCents / 100, subtotal, redeemedQty]
      );
    }

    const totalAmount = Math.max(0, subtotalCents - redeemedDiscountCents) / 100;
    await connection.execute(
      'UPDATE orders SET subtotal = ?, discount_type = ?, discount_amount = ?, total_amount = ? WHERE order_id = ?',
      [
        subtotalCents / 100,
        redeemedDiscountCents > 0 ? 'Hungry Points Redemption' : 'None',
        redeemedDiscount,
        totalAmount,
        orderResult.insertId,
      ]
    );

    await connection.commit();
    return res.status(201).json({
      message: 'Order created successfully',
      order_id: orderResult.insertId,
      order_number: orderNumber,
      dining_option: diningOption,
      customer_phone: customerPhone,
      points_earned: pointsEarned,
      points_redeemed: pointsRedeemed,
      total_amount: totalAmount,
      status: 'Pending Payment',
      payment_status: 'Unpaid',
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order creation error:', err);
    return res.status(500).json({ message: 'Failed to place order' });
  } finally {
    connection?.release();
  }
});

// PATCH /api/orders/:id/dining-option
app.patch('/api/orders/:id/dining-option', requireCashierOrAdmin, async (req, res) => {
  try {
    const diningOption = parseStrictDiningOption(req.body.dining_option ?? req.body.order_type);
    if (!diningOption) {
      return res.status(400).json({ message: 'Invalid dining option. Choose Dine In or Takeout.' });
    }

    const [orderColsRows] = await db.execute('SHOW COLUMNS FROM orders');
    const orderCols = new Set(orderColsRows.map((c) => c.Field));
    const targetCols = [];
    if (orderCols.has('order_type')) targetCols.push('order_type');
    if (orderCols.has('dining_option')) targetCols.push('dining_option');

    if (!targetCols.length) {
      return res.status(500).json({ message: 'Dining option column is not configured on orders table.' });
    }

    const setClause = targetCols.map((col) => `${col} = ?`).join(', ');
    const [result] = await db.execute(
      `UPDATE orders SET ${setClause} WHERE order_id = ?`,
      [...targetCols.map(() => diningOption), req.params.id]
    );
    if (!result.affectedRows) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    await logAction(
      req.user.user_id,
      'ORDER_DINING_OPTION_UPDATE',
      `Set order ID ${req.params.id} dining option to ${diningOption}`,
      req.ip
    );

    return res.json({ message: 'Dining option updated', dining_option: diningOption });
  } catch (err) {
    console.error('Dining option update error:', err);
    return res.status(500).json({ message: 'Failed to update dining option.' });
  }
});

// Public Customer Online Checkout (GCash / Cards via Xendit)
app.post('/api/orders/:id/online-checkout', limitOrderRequests, async (req, res) => {
  if (!XENDIT_SECRET_KEY) {
    return res.status(500).json({ message: 'Online payment is not configured yet.' });
  }
  try {
    const [orders] = await db.execute(
      'SELECT order_id, order_number, total_amount, status, payment_status FROM orders WHERE order_id = ?',
      [req.params.id]
    );
    const order = orders[0];
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      return res.status(409).json({ message: 'This order is already paid or cancelled.' });
    }

    const amount = Number(Number(order.total_amount).toFixed(2));
    if (amount < 1) {
      return res.status(400).json({ message: 'Minimum online payment amount is P1.00.' });
    }

    const clientOrigin = String(req.headers.origin || FRONTEND_URL).replace(/\/+$/, '');
    const response = await fetch('https://api.xendit.co/v2/invoices', {
      method: 'POST',
      headers: xenditHeaders(),
      body: JSON.stringify({
        external_id: `${order.order_number}-${Date.now()}`,
        amount,
        currency: 'PHP',
        description: `Mr. Hungry Order ${order.order_number}`,
        payment_methods: ['GCASH', 'CREDIT_CARD', 'DEBIT_CARD'],
        success_redirect_url: `${clientOrigin}/customer/order/${order.order_id}`,
        failure_redirect_url: `${clientOrigin}/customer/order/${order.order_id}`,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(400).json({
        message: data?.message || 'Unable to start online payment.',
      });
    }

    return res.json({
      invoice_id: data.id,
      checkout_url: data.invoice_url,
    });
  } catch (err) {
    console.error('Customer online checkout error:', err);
    return res.status(500).json({ message: 'Failed to start online payment.' });
  }
});

// Public Customer Online Payment Verification (called automatically when returning from Xendit)
app.post('/api/orders/:id/online-verify', async (req, res) => {
  const { invoice_id } = req.body;
  if (!invoice_id || !XENDIT_SECRET_KEY) {
    return res.status(400).json({ message: 'Missing invoice_id.' });
  }

  let connection;
  try {
    const checkRes = await fetch(
      `https://api.xendit.co/v2/invoices/${encodeURIComponent(invoice_id)}`,
      { headers: xenditHeaders() }
    );
    const invoice = await checkRes.json();
    if (!checkRes.ok) {
      return res.status(400).json({ message: 'Unable to verify online payment.' });
    }

    const isPaid = invoice.status === 'PAID' || invoice.status === 'SETTLED';
    if (!isPaid) {
      return res.json({ paid: false, status: invoice.status });
    }

    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      `SELECT order_id, order_number, total_amount, status, payment_status, paid_at,
              customer_phone, points_earned, points_redeemed
       FROM orders WHERE order_id = ? FOR UPDATE`,
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }

    const paidAmount = Number(Number(invoice.amount).toFixed(2));
    const orderTotal = Number(Number(order.total_amount).toFixed(2));
    if (paidAmount !== orderTotal) {
      await connection.rollback();
      return res.status(409).json({ message: 'Paid amount does not match order total.' });
    }

    if (order.payment_status === 'Paid') {
      await connection.commit();
      return res.json({ paid: true, status: order.status, payment_status: 'Paid' });
    }

    const [staffRows] = await connection.execute(
      "SELECT user_id FROM users WHERE role IN ('cashier', 'admin') ORDER BY user_id ASC LIMIT 1"
    );
    const systemCashierId = staffRows[0]?.user_id || 1;
    const methodLabel = String(invoice.payment_method || '').toUpperCase().includes('CARD') ? 'Card' : 'GCash';

    await connection.execute(
      `INSERT INTO payments (order_id, cashier_id, payment_method, amount_paid, change_amount)
       VALUES (?, ?, ?, ?, 0)`,
      [order.order_id, systemCashierId, methodLabel, paidAmount]
    );

    await connection.execute(
      `UPDATE orders
       SET status = 'Paid', payment_status = 'Paid', paid_at = NOW()
       WHERE order_id = ?`,
      [order.order_id]
    );
    await settleLoyaltyPoints(connection, order, null, req.ip);

    await connection.commit();
    return res.json({ paid: true, status: 'Paid', payment_status: 'Paid' });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Customer online verify error:', err);
    return res.status(500).json({ message: 'Failed to verify online payment.' });
  } finally {
    connection?.release();
  }
});

app.get('/api/orders/:identifier/status', async (req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
    const orders = await query(
      `SELECT o.order_id, o.order_number, ${diningSelect} o.status, o.payment_status,
              o.paid_at, o.created_at, o.customer_phone, o.points_earned, o.points_redeemed,
              CASE WHEN o.customer_phone IS NULL THEN NULL ELSE COALESCE(la.points_balance, 0) END AS current_points_balance
       FROM orders o
       LEFT JOIN loyalty_accounts la ON la.phone_number = o.customer_phone
       WHERE o.order_id = ? OR o.order_number = ? LIMIT 1`,
      [req.params.identifier, req.params.identifier]
    );
    if (!orders.length) return res.status(404).json({ message: 'Order not found.' });
    orders[0].dining_option = normalizeDiningOption(orders[0].dining_option);
    const items = await query(
      `SELECT order_item_id, product_id, quantity, unit_price, subtotal,
              COALESCE(redeemed_qty, 0) AS redeemed_qty
       FROM order_items
       WHERE order_id = ?
       ORDER BY order_item_id`,
      [orders[0].order_id]
    );
    return res.json({ ...orders[0], items });
  } catch (err) {
    console.error('Order status lookup error:', err);
    return res.status(500).json({ message: 'Failed to retrieve order status' });
  }
});

app.get('/api/kitchen/orders', requireKitchenStaff, async (_req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
    const orders = await query(
      `SELECT order_id, order_number, ${diningSelect} status, created_at
       FROM orders
       WHERE payment_status = 'Paid' AND status IN ('Paid', 'Preparing')
       ORDER BY created_at ASC, order_id ASC`
    );
    if (!orders.length) return res.json([]);

    const placeholders = orders.map(() => '?').join(', ');
    const orderIds = orders.map((order) => order.order_id);
    const items = await query(
      `SELECT oi.order_id, oi.quantity, p.product_name
       FROM order_items oi
       JOIN products p ON p.product_id = oi.product_id
       WHERE oi.order_id IN (${placeholders})
       ORDER BY oi.order_id ASC, oi.order_item_id ASC`,
      orderIds
    );

    const itemsByOrderId = new Map(orders.map((order) => [order.order_id, []]));
    for (const item of items) {
      itemsByOrderId.get(item.order_id).push({
        product_name: item.product_name,
        quantity: item.quantity,
      });
    }

    return res.json(
      orders.map((order) => ({
        ...order,
        dining_option: normalizeDiningOption(order.dining_option),
        items: itemsByOrderId.get(order.order_id),
      }))
    );
  } catch (err) {
    console.error('Kitchen queue error:', err);
    return res.status(500).json({ message: 'Failed to load kitchen queue' });
  }
});

app.patch('/api/orders/:id/discount', requireCashierOrAdmin, async (req, res) => {
  const { discount_type: requestedType, discount_value: rawValue } = req.body;
  const fixedDiscount = requestedType === 'Fixed Amount';
  const percentageDiscount = requestedType === 'Percentage';
  const needsValue = fixedDiscount || percentageDiscount;
  const inputValue = Number(rawValue);

  if (!['None', 'Student / Senior / PWD (20%)', 'Fixed Amount', 'Percentage'].includes(requestedType)) {
    return res.status(400).json({ message: 'Choose a supported discount type.' });
  }
  if (needsValue && (rawValue === undefined || rawValue === null || rawValue === '' || !Number.isFinite(inputValue) || inputValue < 0)) {
    return res.status(400).json({ message: 'Enter a valid discount value.' });
  }
  if (percentageDiscount && inputValue > 100) {
    return res.status(400).json({ message: 'Percentage discounts cannot exceed 100%.' });
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      `SELECT order_id, order_number, subtotal, status, payment_status
       FROM orders WHERE order_id = ? FOR UPDATE`,
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      await connection.rollback();
      return res.status(409).json({ message: 'Discounts can only be applied to unpaid orders.' });
    }

    const subtotalCents = Math.max(0, Math.round(Number(order.subtotal) * 100));
    let discountCents = 0;
    let storedType = requestedType;

    if (requestedType === 'Student / Senior / PWD (20%)') {
      discountCents = Math.round(subtotalCents * 0.2);
    } else if (fixedDiscount) {
      discountCents = Math.round(inputValue * 100);
    } else if (percentageDiscount) {
      const percentage = Math.round(inputValue * 100) / 100;
      discountCents = Math.round((subtotalCents * percentage) / 100);
      storedType = `Percentage (${percentage.toFixed(2)}%)`;
    }

    if (discountCents > subtotalCents) {
      await connection.rollback();
      return res.status(400).json({ message: 'Discount cannot exceed the order subtotal.' });
    }

    const discountAmount = discountCents / 100;
    const totalAmount = Math.max(0, subtotalCents - discountCents) / 100;

    await connection.execute(
      `UPDATE orders
       SET discount_type = ?, discount_amount = ?, total_amount = ?
       WHERE order_id = ?`,
      [storedType, discountAmount, totalAmount, order.order_id]
    );

    await connection.commit();
    await logAction(
      req.user.user_id,
      'ORDER_DISCOUNT',
      `Discount ${storedType} (${discountAmount.toFixed(2)}) applied to ${order.order_number}; payable ${totalAmount.toFixed(2)}`,
      req.ip
    );

    return res.json({
      order_id: order.order_id,
      subtotal: subtotalCents / 100,
      discount_type: storedType,
      discount_amount: discountAmount,
      total_amount: totalAmount,
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order discount error:', err);
    return res.status(500).json({ message: 'Failed to apply discount' });
  } finally {
    connection?.release();
  }
});

app.patch('/api/orders/:id/status', requireKitchenStaff, async (req, res) => {
  const nextStatusByCurrent = {
    Paid: 'Preparing',
    Preparing: 'Ready for Pickup',
    'Ready for Pickup': 'Completed',
  };

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      'SELECT order_id, order_number, status, payment_status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.payment_status !== 'Paid') {
      await connection.rollback();
      return res.status(400).json({ message: 'Payment must be confirmed before preparing this order' });
    }

    const nextStatus = nextStatusByCurrent[order.status];
    if (!nextStatus) {
      await connection.rollback();
      return res.status(409).json({ message: 'This order cannot be advanced to another kitchen status.' });
    }

    await connection.execute('UPDATE orders SET status = ? WHERE order_id = ?', [nextStatus, order.order_id]);
    await connection.commit();

    await logAction(
      req.user.user_id,
      'ORDER_STATUS_UPDATE',
      `Order ${order.order_number} status changed from ${order.status} to ${nextStatus}`,
      req.ip
    );

    return res.json({ order_id: order.order_id, order_number: order.order_number, status: nextStatus });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order status update error:', err);
    return res.status(500).json({ message: 'Failed to update order status' });
  } finally {
    connection?.release();
  }
});

app.patch('/api/orders/:id/cancel', requireCashier, async (req, res) => {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      'SELECT order_id, order_number, status, payment_status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      await connection.rollback();
      return res.status(409).json({
        message: 'Paid orders can no longer be cancelled.',
      });
    }

    await connection.execute(
      "UPDATE orders SET status = 'Cancelled' WHERE order_id = ?",
      [order.order_id]
    );

    await connection.commit();
    await logAction(
      req.user.user_id,
      'ORDER_CANCELLED',
      `Cancelled unpaid order ${order.order_number}`,
      req.ip
    );

    return res.json({
      order_id: order.order_id,
      order_number: order.order_number,
      status: 'Cancelled',
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order cancellation error:', err);
    return res.status(500).json({ message: 'Failed to cancel order' });
  } finally {
    connection?.release();
  }
});

// PATCH /api/orders/:id/items - Add, adjust quantity, or void an individual product (Unpaid orders only)
app.patch('/api/orders/:id/items', requireCashier, async (req, res) => {
  const { action, product_id, order_item_id, quantity } = req.body;
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      'SELECT * FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      await connection.rollback();
      return res.status(409).json({
        message: 'Items can only be added, adjusted, or voided before payment is confirmed.',
      });
    }

    const [colRows] = await connection.execute('SHOW COLUMNS FROM order_items');
    const cols = new Set(colRows.map((c) => c.Field));
    const generatedCols = new Set(
      colRows.filter((c) => String(c.Extra || '').includes('GENERATED')).map((c) => c.Field)
    );
    const pkCol = cols.has('order_item_id') ? 'order_item_id' : 'id';
    let auditDetail = '';

    if (action === 'add') {
      const addQty = Math.max(1, Math.floor(Number(quantity) || 1));
      const [products] = await connection.execute(
        'SELECT product_id, product_name, price, is_available FROM products WHERE product_id = ?',
        [product_id]
      );
      const product = products[0];
      if (!product) {
        await connection.rollback();
        return res.status(404).json({ message: 'Product not found.' });
      }
      if (!product.is_available) {
        await connection.rollback();
        return res.status(400).json({ message: `${product.product_name} is currently sold out.` });
      }

      const [existing] = await connection.execute(
        `SELECT ${pkCol} AS item_pk, quantity, unit_price FROM order_items WHERE order_id = ? AND product_id = ?`,
        [order.order_id, product.product_id]
      );

      if (existing.length) {
        const newQty = Number(existing[0].quantity) + addQty;
        const newSub = Number((newQty * Number(existing[0].unit_price)).toFixed(2));
        if (cols.has('subtotal') && !generatedCols.has('subtotal')) {
          await connection.execute(
            `UPDATE order_items SET quantity = ?, subtotal = ? WHERE ${pkCol} = ?`,
            [newQty, newSub, existing[0].item_pk]
          );
        } else {
          await connection.execute(
            `UPDATE order_items SET quantity = ? WHERE ${pkCol} = ?`,
            [newQty, existing[0].item_pk]
          );
        }
      } else {
        const unitPrice = Number(product.price);
        const sub = Number((addQty * unitPrice).toFixed(2));
        const insertCols = ['order_id', 'product_id', 'quantity', 'unit_price'];
        const insertVals = [order.order_id, product.product_id, addQty, unitPrice];

        if (cols.has('product_name')) {
          insertCols.push('product_name');
          insertVals.push(product.product_name);
        }
        if (cols.has('subtotal') && !generatedCols.has('subtotal')) {
          insertCols.push('subtotal');
          insertVals.push(sub);
        }

        const placeholders = insertCols.map(() => '?').join(', ');
        await connection.execute(
          `INSERT INTO order_items (${insertCols.join(', ')}) VALUES (${placeholders})`,
          insertVals
        );
      }

      auditDetail = `Added ${addQty}x ${product.product_name} to unpaid order ${order.order_number}`;
    } else if (action === 'update' || action === 'remove') {
      const [itemRows] = await connection.execute(
        `SELECT oi.*, oi.${pkCol} AS item_pk, ${cols.has('product_name') ? 'oi.product_name' : 'p.product_name'} AS resolved_name
         FROM order_items oi
         LEFT JOIN products p ON oi.product_id = p.product_id
         WHERE oi.order_id = ? AND (oi.${pkCol} = ? OR oi.product_id = ?)`,
        [order.order_id, order_item_id || 0, product_id || 0]
      );
      const targetItem = itemRows[0];
      if (!targetItem) {
        await connection.rollback();
        return res.status(404).json({ message: 'Order item not found.' });
      }

      const [allItems] = await connection.execute(
        `SELECT ${pkCol} FROM order_items WHERE order_id = ?`,
        [order.order_id]
      );

      const nextQty = action === 'remove' ? 0 : Math.floor(Number(quantity) || 0);
      if (nextQty <= 0) {
        if (allItems.length <= 1) {
          await connection.rollback();
          return res.status(400).json({
            message: 'Cannot remove the last item. Use "Cancel" instead.',
          });
        }
        await connection.execute(
          `DELETE FROM order_items WHERE ${pkCol} = ?`,
          [targetItem.item_pk]
        );
        auditDetail = `Voided ${targetItem.quantity}x ${targetItem.resolved_name} from unpaid order ${order.order_number}`;
      } else {
        const newSub = Number((nextQty * Number(targetItem.unit_price)).toFixed(2));
        if (cols.has('subtotal') && !generatedCols.has('subtotal')) {
          await connection.execute(
            `UPDATE order_items SET quantity = ?, subtotal = ? WHERE ${pkCol} = ?`,
            [nextQty, newSub, targetItem.item_pk]
          );
        } else {
          await connection.execute(
            `UPDATE order_items SET quantity = ? WHERE ${pkCol} = ?`,
            [nextQty, targetItem.item_pk]
          );
        }
        auditDetail = `Updated ${targetItem.resolved_name} qty (${targetItem.quantity} -> ${nextQty}) on unpaid order ${order.order_number}`;
      }
    } else {
      await connection.rollback();
      return res.status(400).json({ message: 'Invalid item action.' });
    }

    const [updatedItems] = await connection.execute(
      `SELECT oi.*,
              oi.${pkCol} AS order_item_id,
              ${cols.has('product_name') ? 'oi.product_name' : 'p.product_name'} AS product_name,
              ${cols.has('subtotal') ? 'oi.subtotal' : '(oi.quantity * oi.unit_price)'} AS subtotal
       FROM order_items oi
       LEFT JOIN products p ON oi.product_id = p.product_id
       WHERE oi.order_id = ?
       ORDER BY oi.${pkCol} ASC`,
      [order.order_id]
    );

    const newSubtotal = Number(
      updatedItems.reduce((sum, row) => sum + Number(row.subtotal), 0).toFixed(2)
    );
    let newDiscount = 0;
    const pctMatch = /^Percentage \(([\d.]+)%\)$/.exec(order.discount_type || '');
    if (order.discount_type === 'Student / Senior / PWD (20%)') {
      newDiscount = Number((newSubtotal * 0.2).toFixed(2));
    } else if (pctMatch) {
      newDiscount = Number((newSubtotal * (Number(pctMatch[1]) / 100)).toFixed(2));
    } else if (order.discount_type === 'Fixed Amount') {
      newDiscount = Math.min(Number(order.discount_amount || 0), newSubtotal);
    }
    const newTotal = Number(Math.max(0, newSubtotal - newDiscount).toFixed(2));

    await connection.execute(
      'UPDATE orders SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE order_id = ?',
      [newSubtotal, newDiscount, newTotal, order.order_id]
    );

    await connection.commit();
    if (typeof logAction === 'function') {
      await logAction(req.user.user_id, 'ORDER_ITEMS_UPDATED', auditDetail, req.ip);
    }

    const [freshOrders] = await db.execute('SELECT * FROM orders WHERE order_id = ?', [order.order_id]);
    if (freshOrders[0]) {
      freshOrders[0].dining_option = normalizeDiningOption(
        freshOrders[0].dining_option ?? freshOrders[0].order_type
      );
    }
    return res.json({ order: freshOrders[0], items: updatedItems });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order item modification error:', err);
    return res.status(500).json({
      message: err.sqlMessage || err.message || 'Failed to update order items.',
    });
  } finally {
    connection?.release();
  }
});

app.get('/api/orders', requireCashier, async (_req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
      const orders = await query(
        `SELECT o.order_id, o.order_number, ${diningSelect} o.subtotal, o.discount_type, o.discount_amount,
                o.total_amount, o.status, o.payment_status, o.paid_at, o.created_at, o.customer_phone,
                o.points_earned, o.points_redeemed,
                CASE WHEN o.customer_phone IS NULL THEN NULL ELSE COALESCE(la.points_balance, 0) END AS current_points_balance
         FROM orders o
         LEFT JOIN loyalty_accounts la ON la.phone_number = o.customer_phone
         ORDER BY o.created_at DESC, o.order_id DESC`
    );
      return res.json(
        orders.map((order) => ({
          ...order,
          dining_option: normalizeDiningOption(order.dining_option),
        }))
      );
    } catch (err) {
      console.error('Orders fetch error:', err);
      return res.status(500).json({ message: 'Failed to retrieve orders' });
    }
});

async function fetchOrderDetails(identifier) {
    const diningSelect = await getDiningSelectSql();
    const [order] = await query(
      `SELECT o.order_id, o.order_number, ${diningSelect} o.subtotal, o.discount_type, o.discount_amount,
              o.total_amount, o.status, o.payment_status, o.paid_at, o.created_at, o.customer_phone,
              o.points_earned, o.points_redeemed,
              CASE WHEN o.customer_phone IS NULL THEN NULL ELSE COALESCE(la.points_balance, 0) END AS current_points_balance
       FROM orders o
       LEFT JOIN loyalty_accounts la ON la.phone_number = o.customer_phone
       WHERE o.order_id = ? OR o.order_number = ? LIMIT 1`,
      [identifier, identifier]
    );
    if (!order) return null;
    order.dining_option = normalizeDiningOption(order.dining_option);
    const items = await query(
      `SELECT oi.product_id, oi.quantity, oi.unit_price, oi.subtotal, oi.redeemed_qty, p.product_name
       FROM order_items oi
       JOIN products p ON p.product_id = oi.product_id
       WHERE oi.order_id = ? ORDER BY oi.order_item_id`,
      [order.order_id]
    );
    return { order, items };
}

app.get('/api/orders/number/:orderNumber', requireCashier, async (req, res) => {
    try {
      const result = await fetchOrderDetails(req.params.orderNumber);
      if (!result) return res.status(404).json({ message: 'Order not found.' });
      return res.json(result);
    } catch (err) {
      console.error('Order lookup error:', err);
      return res.status(500).json({ message: 'Failed to retrieve order details' });
    }
});

app.get('/api/orders/:identifier', requireCashier, async (req, res) => {
    try {
      const result = await fetchOrderDetails(req.params.identifier);
      if (!result) return res.status(404).json({ message: 'Order not found.' });
      return res.json(result);
  } catch (err) {
    console.error('Order lookup error:', err);
    return res.status(500).json({ message: 'Failed to retrieve order details' });
  }
});

app.post(['/api/orders/:identifier/payment', '/api/orders/:identifier/pay'], requireCashier, async (req, res) => {
  const paymentMethod = req.body.payment_method;
  const amountPaid = Number(req.body.amount_paid);
  if (!['Cash', 'GCash'].includes(paymentMethod)) {
    return res.status(400).json({ message: 'Choose Cash or GCash as the payment method.' });
  }
  if (!Number.isFinite(amountPaid) || amountPaid < 0) {
    return res.status(400).json({ message: 'Enter a valid payment amount.' });
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      `SELECT order_id, order_number, total_amount, status, payment_status,
              customer_phone, points_earned, points_redeemed
       FROM orders WHERE order_id = ? OR order_number = ? LIMIT 1 FOR UPDATE`,
      [req.params.identifier, req.params.identifier]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      await connection.rollback();
      return res.status(409).json({ message: 'This order has already been paid, completed, or cancelled.' });
    }

    const totalCents = Math.round(Number(order.total_amount) * 100);
    const paidCents = Math.round(amountPaid * 100);
    if (paidCents < totalCents) {
      await connection.rollback();
      return res.status(400).json({ message: 'Payment must cover the full order total.' });
    }

    const changeAmount = paymentMethod === 'Cash' ? (paidCents - totalCents) / 100 : 0;
    if (paymentMethod === 'GCash' && paidCents !== totalCents) {
      await connection.rollback();
      return res.status(400).json({ message: 'GCash payment must match the order total exactly.' });
    }

    await connection.execute(
      `INSERT INTO payments (order_id, cashier_id, payment_method, amount_paid, change_amount)
       VALUES (?, ?, ?, ?, ?)`,
      [order.order_id, req.user.user_id, paymentMethod, paidCents / 100, changeAmount]
    );

    await connection.execute(
      `UPDATE orders
       SET status = 'Paid', payment_status = 'Paid', paid_at = NOW()
       WHERE order_id = ?`,
      [order.order_id]
    );
    await settleLoyaltyPoints(connection, order, req.user.user_id, req.ip);

    const [paidOrder] = await connection.execute(
      'SELECT paid_at FROM orders WHERE order_id = ?',
      [order.order_id]
    );

    await connection.commit();
    await logAction(req.user.user_id, 'ORDER_PAYMENT', `Paid ${order.order_number} via ${paymentMethod}`, req.ip);
    await logAction(
      req.user.user_id,
      'ORDER_STATUS_UPDATE',
      `Order ${order.order_number} status changed from Pending Payment to Paid`,
      req.ip
    );

    return res.json({
      message: 'Payment confirmed successfully',
      status: 'Paid',
      payment_status: 'Paid',
      paid_at: paidOrder[0].paid_at,
      change_amount: changeAmount,
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order payment error:', err);
    return res.status(500).json({ message: 'Failed to complete payment' });
  } finally {
    connection?.release();
  }
});

// POST /api/orders/:id/gcash-checkout - Create a Xendit GCash Invoice
app.post('/api/orders/:id/gcash-checkout', requireCashier, async (req, res) => {
  if (!XENDIT_SECRET_KEY) {
    return res.status(500).json({ message: 'XENDIT_SECRET_KEY is missing in .env' });
  }
  try {
    const [orders] = await db.execute(
      'SELECT order_id, order_number, total_amount, status, payment_status FROM orders WHERE order_id = ?',
      [req.params.id]
    );
    const order = orders[0];
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'Pending Payment' || order.payment_status !== 'Unpaid') {
      return res.status(409).json({ message: 'This order is already paid or cannot be paid.' });
    }

    const amount = Number(Number(order.total_amount).toFixed(2));
    if (amount < 1) {
      return res.status(400).json({ message: 'Minimum GCash amount is P1.00.' });
    }

    const clientOrigin = String(req.headers.origin || FRONTEND_URL).replace(/\/+$/, '');
    const response = await fetch('https://api.xendit.co/v2/invoices', {
      method: 'POST',
      headers: xenditHeaders(),
      body: JSON.stringify({
        external_id: `${order.order_number}-${Date.now()}`,
        amount,
        currency: 'PHP',
        description: `Mr. Hungry Order ${order.order_number}`,
        payment_methods: ['GCASH'],
        success_redirect_url: `${clientOrigin}/cashier`,
        failure_redirect_url: `${clientOrigin}/cashier`,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(400).json({
        message: data?.message || 'Failed to create Xendit GCash invoice.',
      });
    }

    return res.json({
      invoice_id: data.id,
      checkout_url: data.invoice_url,
    });
  } catch (err) {
    console.error('GCash checkout error:', err);
    return res.status(500).json({ message: 'Failed to start online GCash payment.' });
  }
});

// POST /api/orders/:id/gcash-verify - Verify Xendit GCash invoice, record in payments, and mark order Paid
app.post('/api/orders/:id/gcash-verify', requireCashier, async (req, res) => {
  const { invoice_id } = req.body;
  if (!invoice_id) {
    return res.status(400).json({ message: 'Missing invoice_id.' });
  }

  let connection;
  try {
    const checkRes = await fetch(
      `https://api.xendit.co/v2/invoices/${encodeURIComponent(invoice_id)}`,
      { headers: xenditHeaders() }
    );
    const invoice = await checkRes.json();
    if (!checkRes.ok) {
      return res.status(400).json({ message: 'Unable to check GCash status.' });
    }

    const isPaid = invoice.status === 'PAID' || invoice.status === 'SETTLED';
    if (!isPaid) {
      return res.json({ paid: false, status: invoice.status });
    }

    connection = await db.getConnection();
    await connection.beginTransaction();

    const [orders] = await connection.execute(
      `SELECT order_id, order_number, total_amount, status, payment_status, paid_at,
              customer_phone, points_earned, points_redeemed
       FROM orders WHERE order_id = ? FOR UPDATE`,
      [req.params.id]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }

    const paidAmount = Number(Number(invoice.amount).toFixed(2));
    const orderTotal = Number(Number(order.total_amount).toFixed(2));
    if (paidAmount !== orderTotal) {
      await connection.rollback();
      return res.status(409).json({
        message: 'Paid GCash amount does not match the updated order total.',
      });
    }

    if (order.payment_status === 'Paid') {
      await connection.commit();
      return res.json({
        paid: true,
        status: order.status,
        payment_status: 'Paid',
        paid_at: order.paid_at,
        reference: invoice.id,
      });
    }

    await connection.execute(
      `INSERT INTO payments (order_id, cashier_id, payment_method, amount_paid, change_amount)
       VALUES (?, ?, 'GCash', ?, 0)`,
      [order.order_id, req.user.user_id, paidAmount]
    );

    await connection.execute(
      `UPDATE orders
       SET status = 'Paid', payment_status = 'Paid', paid_at = NOW()
       WHERE order_id = ?`,
      [order.order_id]
    );
    await settleLoyaltyPoints(connection, order, req.user.user_id, req.ip);

    const [paidOrder] = await connection.execute(
      'SELECT paid_at FROM orders WHERE order_id = ?',
      [order.order_id]
    );

    await connection.commit();
    await logAction(
      req.user.user_id,
      'ORDER_PAYMENT',
      `Paid ${order.order_number} via Online GCash (Xendit Ref: ${invoice.id})`,
      req.ip
    );
    await logAction(
      req.user.user_id,
      'ORDER_STATUS_UPDATE',
      `Order ${order.order_number} status changed from Pending Payment to Paid`,
      req.ip
    );

    return res.json({
      paid: true,
      status: 'Paid',
      payment_status: 'Paid',
      paid_at: paidOrder[0].paid_at,
      reference: invoice.id,
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('GCash verify error:', err);
    return res.status(500).json({ message: 'Failed to verify GCash payment.' });
  } finally {
    connection?.release();
  }
});

app.post('/api/webhooks/xendit', async (req, res) => {
  const callbackToken = String(req.get('x-callback-token') || '');
  const expectedToken = Buffer.from(XENDIT_CALLBACK_TOKEN);
  const receivedToken = Buffer.from(callbackToken);
  if (!XENDIT_CALLBACK_TOKEN) {
    return res.status(503).json({ message: 'Xendit webhook authentication is not configured.' });
  }
  if (
    receivedToken.length !== expectedToken.length ||
    !timingSafeEqual(receivedToken, expectedToken)
  ) {
    return res.status(401).json({ message: 'Invalid webhook token.' });
  }

  const externalId = String(req.body?.external_id || '').trim();
  const paymentStatus = String(req.body?.status || '').toUpperCase();
  if (!externalId) {
    return res.status(400).json({ message: 'Missing external_id.' });
  }
  if (!['PAID', 'SETTLED'].includes(paymentStatus)) {
    return res.json({ received: true, paid: false });
  }
  const rawPaidAmount = req.body?.paid_amount ?? req.body?.amount;
  const paidAmount = Number(rawPaidAmount);
  if (!Number.isFinite(paidAmount) || paidAmount < 0) {
    return res.status(400).json({ message: 'Invalid paid amount.' });
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [orders] = await connection.execute(
      `SELECT order_id, order_number, total_amount, status, payment_status,
              customer_phone, points_earned, points_redeemed
       FROM orders
       WHERE ? LIKE CONCAT(order_number, '-%')
       ORDER BY order_id DESC
       LIMIT 1 FOR UPDATE`,
      [externalId]
    );
    const order = orders[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.payment_status === 'Paid') {
      await connection.commit();
      return res.json({ received: true, paid: true, payment_status: 'Paid' });
    }

    if (Number(paidAmount.toFixed(2)) !== Number(Number(order.total_amount).toFixed(2))) {
      await connection.rollback();
      return res.status(409).json({ message: 'Paid amount does not match order total.' });
    }

    const [staffRows] = await connection.execute(
      "SELECT user_id FROM users WHERE role IN ('Cashier', 'Admin') ORDER BY user_id ASC LIMIT 1"
    );
    const systemCashierId = staffRows[0]?.user_id || 1;
    const paymentMethod = String(req.body?.payment_method || '').toUpperCase().includes('CARD')
      ? 'Card'
      : 'GCash';
    await connection.execute(
      `INSERT INTO payments (order_id, cashier_id, payment_method, amount_paid, change_amount)
       VALUES (?, ?, ?, ?, 0)`,
      [order.order_id, systemCashierId, paymentMethod, paidAmount]
    );
    await connection.execute(
      `UPDATE orders
       SET status = 'Paid', payment_status = 'Paid', paid_at = NOW()
       WHERE order_id = ?`,
      [order.order_id]
    );
    await settleLoyaltyPoints(connection, order, null, req.ip);
    await connection.commit();
    return res.json({ received: true, paid: true, payment_status: 'Paid' });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Xendit webhook error:', err);
    return res.status(500).json({ message: 'Failed to process payment webhook.' });
  } finally {
    connection?.release();
  }
});

const paidOrderCriteria = "o.payment_status = 'Paid' AND o.status != 'Cancelled'";

// GET /api/admin/dashboard
app.get('/api/admin/dashboard', requireAdmin, async (req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
    const [salesSummary] = await query(
      `SELECT COALESCE(SUM(o.total_amount), 0) AS totalSales, COUNT(*) AS totalOrders
       FROM orders o
       WHERE ${paidOrderCriteria}`
    );
    const [activeItems] = await query(
      "SELECT COUNT(*) AS activeMenuItems FROM products WHERE availability = 'Available' AND is_archived = 0"
    );
    const recentSales = await query(`
      SELECT o.order_number, ${diningSelect} o.total_amount, o.created_at, p.payment_method
      FROM orders o
      LEFT JOIN payments p ON p.order_id = o.order_id
      WHERE o.status = 'Completed'
      ORDER BY o.created_at DESC
      LIMIT 10
    `);

    return res.json({
      totalSales: salesSummary.totalSales,
      totalOrders: salesSummary.totalOrders,
      activeMenuItems: activeItems.activeMenuItems,
      recentSales: recentSales.map((row) => ({
        ...row,
        dining_option: normalizeDiningOption(row.dining_option),
      })),
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    return res.status(500).json({ message: 'Failed to load dashboard stats' });
  }
});

app.get('/api/admin/loyalty', requireAdmin, async (_req, res) => {
  try {
    const [summary] = await query(
      `SELECT COUNT(*) AS totalMembers,
              COALESCE(SUM(total_earned), 0) AS totalPointsIssued,
              COALESCE(SUM(total_redeemed), 0) AS totalPointsRedeemed
       FROM loyalty_accounts`
    );
    const accounts = await query(
      `SELECT phone_number, points_balance, total_earned, total_redeemed, total_orders
       FROM loyalty_accounts
       ORDER BY points_balance DESC`
    );
    return res.json({
      summary: {
        totalMembers: Number(summary.totalMembers),
        totalPointsIssued: Number(summary.totalPointsIssued),
        totalPointsRedeemed: Number(summary.totalPointsRedeemed),
      },
      accounts,
    });
  } catch (err) {
    console.error('Admin loyalty fetch error:', err);
    return res.status(500).json({ message: 'Failed to retrieve loyalty accounts.' });
  }
});

// GET /api/categories
app.get('/api/categories', requireAdmin, async (req, res) => {
  try {
    const rows = await query(
      'SELECT category_id, category_name, description FROM categories ORDER BY category_id ASC'
    );
    return res.json(rows);
  } catch (err) {
    console.error('Categories error:', err);
    return res.status(500).json({ message: 'Failed to fetch categories' });
  }
});

app.get('/api/products', async (_req, res) => {
  try {
    const rows = await query(`
      SELECT p.product_id, p.category_id, c.category_name, p.product_name,
             p.description, p.price, p.image_url, p.availability, p.is_available,
             COALESCE(p.points_earned, 0) AS points_earned,
             COALESCE(p.points_required, 0) AS points_required, p.created_at, p.is_archived
      FROM products p
      LEFT JOIN categories c ON c.category_id = p.category_id
      WHERE p.is_archived = 0
      ORDER BY p.product_id DESC
    `);
    return res.json(rows);
  } catch (err) {
    console.error('Products fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch products' });
  }
});

app.get('/api/admin/products', requireAdmin, async (_req, res) => {
  try {
    const rows = await query(`
      SELECT p.product_id, p.category_id, c.category_name, p.product_name,
             p.description, p.price, p.image_url, p.availability, p.is_available,
             COALESCE(p.points_earned, 0) AS points_earned,
             COALESCE(p.points_required, 0) AS points_required, p.created_at, p.is_archived
      FROM products p
      LEFT JOIN categories c ON c.category_id = p.category_id
      ORDER BY p.product_id DESC
    `);
    return res.json(rows);
  } catch (err) {
    console.error('Products fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch products' });
  }
});

// POST /api/products
app.post(['/api/products', '/api/admin/products'], requireAdmin, parseProductImage, async (req, res) => {
  let newImageUrl = null;
  try {
    const { category_id, product_name, description, price, image_url, availability } = req.body;
    const pointsEarned = parsePointsValue(req.body.points_earned);
    const pointsRequired = parsePointsValue(req.body.points_required);
    if (!product_name || !category_id || price === undefined) {
      return res.status(400).json({ message: 'product_name, category_id, and price are required' });
    }
    if (pointsEarned === null || pointsRequired === null) {
      return res.status(400).json({ message: 'Points values must be non-negative integers.' });
    }
    if (!['Available', 'Unavailable'].includes(availability || 'Available')) {
      return res.status(400).json({ message: 'Invalid availability status' });
    }

    newImageUrl = await saveProductImage(req.file);

    const result = await query(
      `INSERT INTO products
         (category_id, product_name, description, price, image_url, availability, is_available, points_earned, points_required)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        category_id,
        product_name,
        description || null,
        price,
        newImageUrl || image_url || null,
        availability || 'Available',
        (availability || 'Available') === 'Available' ? 1 : 0,
        pointsEarned,
        pointsRequired,
      ]
    );

    await logAction(
      req.user.user_id,
      'MENU_AVAILABILITY_UPDATE',
      `Created menu item ${product_name} as ${availability || 'Available'}`,
      req.ip
    );

    return res.status(201).json({ product_id: result.insertId, message: 'Menu item created' });
  } catch (err) {
    if (newImageUrl) {
      try {
        await removeProductImage(newImageUrl);
      } catch (cleanupError) {
        console.error('New product image cleanup error:', cleanupError);
      }
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    console.error('Product create error:', err);
    return res.status(500).json({ message: 'Failed to create menu item' });
  }
});

// PUT /api/products/:id
app.put(['/api/products/:id', '/api/admin/products/:id'], requireAdmin, parseProductImage, async (req, res) => {
  let newImageUrl = null;
  try {
    const { category_id, product_name, description, price, image_url, availability } = req.body;
    if (!['Available', 'Unavailable'].includes(availability)) {
      return res.status(400).json({ message: 'Invalid availability status' });
    }

    const existingProducts = await query(
      'SELECT image_url, points_earned, points_required FROM products WHERE product_id = ?',
      [req.params.id]
    );
    if (!existingProducts.length) {
      return res.status(404).json({ message: 'Menu item not found.' });
    }
    const pointsEarned = parsePointsValue(req.body.points_earned, Number(existingProducts[0].points_earned) || 0);
    const pointsRequired = parsePointsValue(req.body.points_required, Number(existingProducts[0].points_required) || 0);
    if (pointsEarned === null || pointsRequired === null) {
      return res.status(400).json({ message: 'Points values must be non-negative integers.' });
    }

    newImageUrl = await saveProductImage(req.file);
    const nextImageUrl = newImageUrl || image_url || null;

    await query(
      `UPDATE products
       SET category_id = ?, product_name = ?, description = ?, price = ?, image_url = ?, availability = ?, is_available = ?,
           points_earned = ?, points_required = ?
       WHERE product_id = ?`,
      [
        category_id,
        product_name,
        description || null,
        price,
        nextImageUrl,
        availability,
        availability === 'Available' ? 1 : 0,
        pointsEarned,
        pointsRequired,
        req.params.id,
      ]
    );

    await logAction(
      req.user.user_id,
      'MENU_AVAILABILITY_UPDATE',
      `Updated menu item ${product_name} availability to ${availability}`,
      req.ip
    );

    if (existingProducts[0].image_url !== nextImageUrl) {
      try {
        await removeProductImage(existingProducts[0].image_url);
      } catch (cleanupError) {
        console.error('Old product image cleanup error:', cleanupError);
      }
    }

    return res.json({ message: 'Menu item updated' });
  } catch (err) {
    if (newImageUrl) {
      try {
        await removeProductImage(newImageUrl);
      } catch (cleanupError) {
        console.error('New product image cleanup error:', cleanupError);
      }
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    console.error('Product update error:', err);
    return res.status(500).json({ message: 'Failed to update menu item' });
  }
});

// PATCH /api/products/:id/availability
app.patch('/api/products/:id/availability', requireCashierOrAdmin, async (req, res) => {
  try {
    const availability =
      typeof req.body.is_available === 'boolean' || req.body.is_available === 0 || req.body.is_available === 1
        ? Boolean(req.body.is_available)
          ? 'Available'
          : 'Unavailable'
        : req.body.availability;

    if (!['Available', 'Unavailable'].includes(availability)) {
      return res.status(400).json({ message: 'Invalid availability status' });
    }

    const [result] = await db.execute(
      'UPDATE products SET availability = ?, is_available = ? WHERE product_id = ?',
      [availability, availability === 'Available' ? 1 : 0, req.params.id]
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Menu item not found.' });

    await logAction(
      req.user.user_id,
      'MENU_AVAILABILITY_UPDATE',
      `Set product ID ${req.params.id} availability to ${availability}`,
      req.ip
    );

    return res.json({ message: 'Availability updated', is_available: availability === 'Available' });
  } catch (err) {
    console.error('Availability update error:', err);
    return res.status(500).json({ message: 'Failed to toggle availability' });
  }
});

app.get('/api/cashier/products', requireCashier, async (_req, res) => {
  try {
    const rows = await query(
      'SELECT product_id, product_name, is_available, is_archived FROM products WHERE is_archived = 0 ORDER BY product_name'
    );
    return res.json(rows);
  } catch (err) {
    console.error('Cashier menu fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch menu availability' });
  }
});

app.get('/api/cashier/orders', requireCashier, async (_req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
    const rows = await query(
      `SELECT order_id, order_number, ${diningSelect} total_amount, status, payment_status, created_at
       FROM orders
       ORDER BY created_at DESC
       LIMIT 50`
    );
    return res.json(
      rows.map((row) => ({
        ...row,
        dining_option: normalizeDiningOption(row.dining_option),
      }))
    );
  } catch (err) {
    console.error('Cashier orders fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch orders list' });
  }
});

// DELETE /api/products/:id
app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const existingProducts = await query(
      'SELECT product_name FROM products WHERE product_id = ?',
      [req.params.id]
    );
    if (!existingProducts.length) {
      return res.status(404).json({ message: 'Menu item not found.' });
    }

    await query('UPDATE products SET is_archived = 1 WHERE product_id = ?', [req.params.id]);
    await logAction(
      req.user.user_id,
      'MENU_ITEM_HIDDEN',
      `Hid menu item ${existingProducts[0].product_name} (ID ${req.params.id})`,
      req.ip
    );
    return res.json({ message: 'Menu item hidden.' });
  } catch (err) {
    console.error('Product delete error:', err);
    return res.status(500).json({ message: 'Failed to hide menu item' });
  }
});

app.patch('/api/products/:id/restore', requireAdmin, async (req, res) => {
  try {
    const existingProducts = await query(
      'SELECT product_name FROM products WHERE product_id = ?',
      [req.params.id]
    );
    if (!existingProducts.length) {
      return res.status(404).json({ message: 'Menu item not found.' });
    }

    await query(
      `UPDATE products
       SET is_archived = 0, is_available = 1, availability = 'Available'
       WHERE product_id = ?`,
      [req.params.id]
    );
    await logAction(
      req.user.user_id,
      'MENU_ITEM_UNHIDDEN',
      `Unhid menu item ${existingProducts[0].product_name} (ID ${req.params.id})`,
      req.ip
    );
    return res.json({ message: 'Menu item unhidden.' });
  } catch (err) {
    console.error('Product restore error:', err);
    return res.status(500).json({ message: 'Failed to unhide menu item' });
  }
});

// GET /api/admin/sales-logs?from=YYYY-MM-DD&to=YYYY-MM-DD
app.get('/api/admin/sales-logs', requireAdmin, async (req, res) => {
  try {
    const diningSelect = await getDiningSelectSql();
    const { from, to } = req.query;
    let sql = `
      SELECT o.order_id, o.order_number, ${diningSelect} o.total_amount, o.created_at,
             p.payment_method, COALESCE(SUM(oi.quantity), 0) AS total_items
      FROM orders o
      LEFT JOIN payments p ON p.order_id = o.order_id
      LEFT JOIN order_items oi ON oi.order_id = o.order_id
      WHERE o.status = 'Completed'
    `;
    const params = [];

    if (from) {
      sql += ' AND DATE(o.created_at) >= ?';
      params.push(from);
    }
    if (to) {
      sql += ' AND DATE(o.created_at) <= ?';
      params.push(to);
    }
    sql += ' GROUP BY o.order_id ORDER BY o.created_at DESC';

    const rows = await query(sql, params);
    return res.json(
      rows.map((row) => ({
        ...row,
        dining_option: normalizeDiningOption(row.dining_option),
      }))
    );
  } catch (err) {
    console.error('Sales logs error:', err);
    return res.status(500).json({ message: 'Failed to fetch sales logs' });
  }
});

app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => {
  try {
    const { q, action, from, to } = req.query;
    let sql = `
      SELECT a.log_id, u.username, u.role, a.action, a.details, a.ip_address, a.created_at
      FROM audit_logs a
      LEFT JOIN users u ON a.user_id = u.user_id
      WHERE 1 = 1
    `;
    const params = [];

    if (typeof q === 'string' && q.trim()) {
      const search = `%${q.trim()}%`;
      sql += ' AND (a.action LIKE ? OR a.details LIKE ? OR u.username LIKE ?)';
      params.push(search, search, search);
    }
    if (typeof action === 'string' && action.trim()) {
      sql += ' AND a.action LIKE ?';
      params.push(`%${action.trim()}%`);
    }
    if (typeof from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
      sql += ' AND DATE(a.created_at) >= ?';
      params.push(from);
    }
    if (typeof to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
      sql += ' AND DATE(a.created_at) <= ?';
      params.push(to);
    }

    sql += ' ORDER BY a.created_at DESC LIMIT 250';
    const rows = await query(sql, params);
    return res.json(rows);
  } catch (err) {
    console.error('Audit logs error:', err);
    return res.status(500).json({ message: 'Failed to fetch audit logs' });
  }
});

app.get('/api/reports/analytics', requireAdmin, async (req, res) => {
  const range = typeof req.query.range === 'string' ? req.query.range : '7d';
  const dateFilters = {
    today: 'AND o.created_at >= CURDATE()',
    '7d': 'AND o.created_at >= CURDATE() - INTERVAL 6 DAY',
    '30d': 'AND o.created_at >= CURDATE() - INTERVAL 29 DAY',
    all: '',
  };

  if (!Object.hasOwn(dateFilters, range)) {
    return res.status(400).json({ message: 'Range must be today, 7d, 30d, or all.' });
  }

  const where = `WHERE ${paidOrderCriteria} ${dateFilters[range]}`;

  try {
    const [summary] = await query(`
      SELECT COALESCE(SUM(o.subtotal), 0) AS gross_sales,
             COALESCE(SUM(o.discount_amount), 0) AS total_discounts_given,
             COALESCE(SUM(o.total_amount), 0) AS net_revenue,
             COUNT(DISTINCT o.order_id) AS paid_order_count,
             COALESCE(
               SUM(o.total_amount) / NULLIF(COUNT(DISTINCT o.order_id), 0),
               0
             ) AS average_order_value
      FROM orders o
      ${where}
    `);

    const dailyRevenue = await query(`
      SELECT DATE_FORMAT(o.created_at, '%Y-%m-%d') AS date,
             COALESCE(SUM(o.total_amount), 0) AS revenue
      FROM orders o
      ${where}
      GROUP BY DATE_FORMAT(o.created_at, '%Y-%m-%d')
      ORDER BY date ASC
    `);

    const topItems = await query(`
      SELECT p.product_id, p.product_name,
             COALESCE(SUM(oi.quantity), 0) AS quantity_sold,
             COALESCE(SUM(oi.subtotal), 0) AS revenue
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.order_id
      JOIN products p ON p.product_id = oi.product_id
      ${where}
      GROUP BY p.product_id, p.product_name
      ORDER BY quantity_sold DESC, revenue DESC
      LIMIT 5
    `);

    return res.json({
      range,
      summary: {
        gross_sales: Number(summary.gross_sales),
        total_discounts_given: Number(summary.total_discounts_given),
        net_revenue: Number(summary.net_revenue),
        paid_order_count: Number(summary.paid_order_count),
        average_order_value: Number(summary.average_order_value),
      },
      daily_revenue: dailyRevenue.map((row) => ({ ...row, revenue: Number(row.revenue) })),
      top_items: topItems.map((row) => ({
        ...row,
        quantity_sold: Number(row.quantity_sold),
        revenue: Number(row.revenue),
      })),
    });
  } catch (err) {
    console.error('Sales analytics error:', err);
    return res.status(500).json({ message: 'Failed to load sales analytics' });
  }
});

// GET /api/admin/users
app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const rows = await query(
      'SELECT user_id, username, role, is_active, created_at FROM users ORDER BY user_id ASC'
    );
    return res.json(rows);
  } catch (err) {
    console.error('Fetch users error:', err);
    return res.status(500).json({ message: err.sqlMessage || 'Failed to load users.' });
  }
});

// POST /api/admin/users - Create a new staff account
app.post('/api/admin/users', requireAdmin, async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const role = String(req.body.role || '');
  const allowedRoles = ['Admin', 'Cashier', 'Kitchen'];
  const currentUserId = Number(req.user?.user_id ?? req.user?.id ?? 0);

  if (username.length < 3) {
    return res.status(400).json({ message: 'Username must be at least 3 characters.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: 'Password must be at least 6 characters.' });
  }
  if (!allowedRoles.includes(role)) {
    return res.status(400).json({ message: 'Please select a valid role.' });
  }

  try {
    const existing = await query('SELECT user_id FROM users WHERE username = ?', [username]);
    if (existing.length) {
      return res.status(409).json({ message: 'That username is already taken.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await query(
      'INSERT INTO users (username, password_hash, role, is_active) VALUES (?, ?, ?, 1)',
      [username, passwordHash, role]
    );

    await query(
      'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)',
      [currentUserId || null, 'USER_CREATE', `Created ${role} account "${username}"`, req.ip]
    );

    return res.status(201).json({
      message: 'Staff account created.',
      user_id: result.insertId,
      username,
      role,
    });
  } catch (err) {
    console.error('Create user error:', err);
    return res.status(500).json({ message: err.sqlMessage || 'Failed to create user account.' });
  }
});

// PATCH /api/admin/users/:id/role
app.patch('/api/admin/users/:id/role', requireAdmin, async (req, res) => {
  const targetUserId = Number(req.params.id);
  const { role } = req.body;
  const allowedRoles = ['Admin', 'Cashier', 'Kitchen'];
  const currentUserId = Number(req.user?.user_id ?? req.user?.id ?? 0);

  if (!allowedRoles.includes(role)) {
    return res.status(400).json({ message: 'Invalid role selected.' });
  }
  if (currentUserId && currentUserId === targetUserId) {
    return res.status(400).json({ message: 'You cannot change your own role while logged in.' });
  }

  try {
    const existing = await query('SELECT user_id, username, role FROM users WHERE user_id = ?', [targetUserId]);
    if (!existing.length) {
      return res.status(404).json({ message: 'User not found.' });
    }

    await query('UPDATE users SET role = ? WHERE user_id = ?', [role, targetUserId]);
    await query(
      'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)',
      [
        currentUserId || null,
        'USER_ROLE_UPDATE',
        `Changed ${existing[0].username} role from ${existing[0].role} to ${role}`,
        req.ip,
      ]
    );

    return res.json({ message: 'User role updated.', user_id: targetUserId, role });
  } catch (err) {
    console.error('Update user role error:', err);
    return res.status(500).json({ message: 'Failed to update user role.' });
  }
});

// PATCH /api/admin/users/:id/status
app.patch('/api/admin/users/:id/status', requireAdmin, async (req, res) => {
  const targetUserId = Number(req.params.id);
  const isActive = req.body.is_active ? 1 : 0;
  const currentUserId = Number(req.user?.user_id ?? req.user?.id ?? 0);

  if (currentUserId && currentUserId === targetUserId) {
    return res.status(400).json({ message: 'You cannot deactivate your own account.' });
  }

  try {
    const existing = await query('SELECT user_id, username, is_active FROM users WHERE user_id = ?', [targetUserId]);
    if (!existing.length) {
      return res.status(404).json({ message: 'User not found.' });
    }

    await query('UPDATE users SET is_active = ? WHERE user_id = ?', [isActive, targetUserId]);
    await query(
      'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)',
      [
        currentUserId || null,
        'USER_STATUS_UPDATE',
        `Set ${existing[0].username} account to ${isActive ? 'Active' : 'Inactive'}`,
        req.ip,
      ]
    );

    return res.json({ message: 'User status updated.', user_id: targetUserId, is_active: isActive });
  } catch (err) {
    console.error('Update user status error:', err);
    return res.status(500).json({ message: 'Failed to update user status.' });
  }
});

// DELETE /api/admin/users/:id - Delete a deactivated user
app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const targetUserId = Number(req.params.id);
  const currentUserId = Number(req.user?.user_id ?? req.user?.id ?? 0);

  if (currentUserId && currentUserId === targetUserId) {
    return res.status(400).json({ message: 'You cannot delete your own account.' });
  }

  try {
    const existing = await query(
      'SELECT user_id, username, role, is_active FROM users WHERE user_id = ?',
      [targetUserId]
    );
    if (!existing.length) {
      return res.status(404).json({ message: 'User not found.' });
    }
    if (existing[0].is_active) {
      return res.status(400).json({ message: 'Deactivate this account before deleting it.' });
    }

    await query('DELETE FROM users WHERE user_id = ?', [targetUserId]);
    await query(
      'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)',
      [
        currentUserId || null,
        'USER_DELETE',
        `Deleted inactive ${existing[0].role} account "${existing[0].username}"`,
        req.ip,
      ]
    );

    return res.json({ message: 'User account deleted.', user_id: targetUserId });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.errno === 1451) {
      return res.status(409).json({
        message: 'Cannot permanently delete this user because they have existing order or audit history. Keep the account deactivated instead.',
      });
    }
    console.error('Delete user error:', err);
    return res.status(500).json({ message: 'Failed to delete user account.' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Mr. Hungry Kitchen API running on http://localhost:${PORT}`);
});