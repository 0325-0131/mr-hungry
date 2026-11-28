const express = require('express');
const router = express.Router();
const db = require('../config/db');

// Create Order (Kiosk Customer)
router.post('/create', async (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    return res.status(400).json({ message: 'Select between 1 and 50 menu item entries.' });
  }

  const quantities = new Map();
  for (const item of items) {
    const productId = Number(item?.product_id);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0 || quantity > 99) {
      return res.status(400).json({ message: 'Order items must have a valid product and quantity.' });
    }
    quantities.set(productId, (quantities.get(productId) || 0) + quantity);
  }
  if ([...quantities.values()].some((quantity) => quantity > 99)) {
    return res.status(400).json({ message: 'Maximum quantity per menu item is 99.' });
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const productIds = [...quantities.keys()];
    const placeholders = productIds.map(() => '?').join(', ');
    const [products] = await connection.execute(
      `SELECT product_id, price FROM products
       WHERE is_available = 1 AND product_id IN (${placeholders}) FOR UPDATE`,
      productIds
    );
    if (products.length !== productIds.length) {
      await connection.rollback();
      return res.status(409).json({ message: 'One or more selected items are no longer available. Refresh the menu.' });
    }

    const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const [orderResult] = await connection.execute(
      `INSERT INTO orders
       (order_number, total_amount, subtotal, discount_type, discount_amount, status, payment_status)
       VALUES (?, 0.00, 0.00, 'None', 0.00, 'Pending Payment', 'Unpaid')`,
      [orderNumber]
    );
    const orderId = orderResult.insertId;
    let totalCents = 0;
    for (const product of products) {
      const quantity = quantities.get(product.product_id);
      const unitPriceCents = Math.round(Number(product.price) * 100);
      const subtotal = unitPriceCents * quantity / 100;
      totalCents += unitPriceCents * quantity;
      await connection.execute(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price, subtotal) VALUES (?, ?, ?, ?, ?)',
        [orderId, product.product_id, quantity, unitPriceCents / 100, subtotal]
      );
    }

    const totalAmount = totalCents / 100;
    await connection.execute(
      'UPDATE orders SET subtotal = ?, total_amount = ? WHERE order_id = ?',
      [totalAmount, totalAmount, orderId]
    );
    await connection.commit();

    res.status(201).json({
      message: 'Order created successfully',
      order_id: orderId,
      order_number: orderNumber,
      total_amount: totalAmount,
      status: 'Pending Payment',
      payment_status: 'Unpaid',
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Order creation error:', err);
    res.status(500).json({ message: 'Failed to place order.' });
  } finally {
    connection?.release();
  }
});

// Retrieve Order Details (Cashier QR Scan)
router.get('/:identifier', async (req, res) => {
  const { identifier } = req.params;
  try {
    const [orders] = await db.execute('SELECT * FROM orders WHERE order_id = ? OR order_number = ?', [identifier, identifier]);
    if (orders.length === 0) return res.status(404).json({ error: 'Order not found' });

    const order = orders[0];
    const [items] = await db.execute(
      `SELECT oi.*, p.product_name 
       FROM order_items oi 
       JOIN products p ON oi.product_id = p.product_id 
       WHERE oi.order_id = ?`,
      [order.order_id]
    );

    res.json({ order, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;