const db = require('../config/db');

const logAction = async (userId, action, details, ipAddress = null) => {
  try {
    const query = 'INSERT INTO audit_logs (user_id, action, details, ip_address) VALUES (?, ?, ?, ?)';
    await db.execute(query, [userId || null, action, details, ipAddress]);
  } catch (err) {
    console.error('Audit Log Error:', err.message);
  }
};

module.exports = logAction;