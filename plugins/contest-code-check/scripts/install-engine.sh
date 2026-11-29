#!/usr/bin/env bash
set -euo pipefail
addon_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node - "$addon_root" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = process.argv[2];
for (const item of JSON.parse(fs.readFileSync(path.join(root,'engine/token-assets.json'),'utf8'))) {
  const digest = createHash('sha256').update(fs.readFileSync(path.join(root,item.file))).digest('hex');
  if (digest !== item.sha256) throw new Error('引擎文件校验失败：'+item.file+'；请重新完整解压发布包。');
}
console.log('语法解析器已内置且校验通过，无需安装 Java 或下载额外引擎。');
NODE
