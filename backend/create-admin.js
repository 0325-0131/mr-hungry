
require('dotenv').config();

const bcrypt = require('bcrypt');
const db = require('./config/db');

async function createAdmin() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  const fullName = process.env.ADMIN_FULL_NAME || 'System Administrator';

  if (!username || !password) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD are required.');
  }

  if (password.length < 10) {
    throw new Error('Admin password must contain at least 10 characters.');
  }

  try {
    const hash = await bcrypt.hash(password, 12);

    await db.execute(
      `INSERT INTO users
       (username, password_hash, full_name, role, status)
       VALUES (?, ?, ?, 'Admin', 'Active')
       ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       full_name = VALUES(full_name),
       role = 'Admin',
       status = 'Active'`,
      [username, hash, fullName]
    );

    console.log('Administrator account created successfully.');
    console.log('Username:', username);

  } finally {
    await db.end();
  }
}

createAdmin().catch(error => {
  console.error('Admin creation failed:', error.message);
  process.exitCode = 1;
});
