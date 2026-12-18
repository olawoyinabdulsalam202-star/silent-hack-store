const bcrypt = require('bcryptjs');

const code = process.argv[2];
if (!code) {
  console.error('Usage: npm run hash-admin -- "your new admin code"');
  process.exit(1);
}
console.log(bcrypt.hashSync(code, 12));
