const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'mrhungry_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Verify MySQL connection on launch
pool.getConnection()
  .then(connection => {
    console.log(' Successfully connected to MySQL database: ' + process.env.DB_NAME);
    connection.release();
  })
  .catch(err => {
    console.error(' Database connection failed:', err.message);
  });

module.exports = pool;