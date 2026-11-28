require('dotenv').config();

const bcrypt = require('bcrypt');
const db = require('./config/db');

async function createCashier() {
  const username = process.env.CASHIER_USERNAME;
  const password = process.env.CASHIER_PASSWORD;
  const fullName = process.env.CASHIER_FULL_NAME || 'Cashier';

  if (!username || !password) {
    throw new Error('CASHIER_USERNAME and CASHIER_PASSWORD are required.');
  }
  if (password.length < 8) {
    throw new Error('Cashier password must contain at least 8 characters.');
  }

  try {
    const [existingUsers] = await db.execute(
      'SELECT user_id, role FROM users WHERE username = ? LIMIT 1',
      [username]
    );
    if (existingUsers.length && existingUsers[0].role !== 'Cashier') {
      throw new Error(`The username "${username}" already belongs to a non-cashier account.`);
    }

    const hash = await bcrypt.hash(password, 12);
    if (existingUsers.length) {
      await db.execute(
        `UPDATE users SET password_hash = ?, full_name = ?, status = 'Active'
         WHERE user_id = ?`,
        [hash, fullName, existingUsers[0].user_id]
      );
    } else {
      await db.execute(
        `INSERT INTO users (username, password_hash, full_name, role, status)
         VALUES (?, ?, ?, 'Cashier', 'Active')`,
        [username, hash, fullName]
      );
    }

    console.log(`Cashier account "${username}" is ready.`);
  } finally {
    await db.end();
  }
}

createCashier().catch((error) => {
  console.error('Cashier account setup failed:', error.message);
  process.exitCode = 1;
});
