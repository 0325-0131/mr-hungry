const express = require('express');
const router = express.Router();
const db = require('../config/db');
const logAction = require('../middleware/auditLogger');

// Fetch Menu Items
router.get('/', async (req, res) => {
  try {
    const [products] = await db.execute(
      `SELECT p.*, c.category_name 
       FROM products p 
       LEFT JOIN categories c ON p.category_id = c.category_id
       WHERE p.is_archived = 0`
    );
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle Real-time Product Availability
router.patch('/:id/availability', async (req, res) => {
  const { id } = req.params;
  const { availability } = req.body;

  try {
    await db.execute('UPDATE products SET availability = ? WHERE product_id = ?', [availability, id]);
    await logAction(null, 'TOGGLE_AVAILABILITY', `Set product ID ${id} availability to ${availability}`, req.ip);
    res.json({ message: `Product availability updated to ${availability}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;