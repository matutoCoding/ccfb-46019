// tsc -p tsconfig.core.json 输出 CommonJS 到 dist-core,
// 但根 package.json 是 "type": "module", 这里补一个 package.json
// 让 Node 把 dist-core 下的 .js 当作 CommonJS 加载(verify.cjs / test 使用)。
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '..', 'dist-core');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2));
console.log('[core:build] dist-core/package.json written (commonjs)');
