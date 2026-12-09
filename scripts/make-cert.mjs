/**
 * 生成局域网真机调试用的自签名证书（仅用于在 iPhone 上通过 HTTPS 打开开发服务）
 *
 * 用法：
 *   node scripts/make-cert.mjs            # 自动检测本机局域网 IP（如 192.168.1.52）
 *   node scripts/make-cert.mjs 192.168.1.52 10.0.0.8   # 手动指定 IP
 *
 * 生成文件：.certs/localhost.crt（证书，iPhone 需安装并信任）、.certs/localhost.key（私钥，不要外传）
 * 有效期 825 天（iOS 对手动信任的证书要求不超过 825 天，否则视为无效）。
 * 依赖：openssl（Git for Windows 自带）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, '.certs')

function lanIps() {
  const out = new Set()
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a && a.family === 'IPv4' && !a.internal) out.add(a.address)
  }
  return [...out]
}

const ips = process.argv.slice(2).filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a))
if (!ips.length) ips.push(...lanIps())
if (!ips.length) {
  console.error('没有检测到局域网 IP，请手动传入：node scripts/make-cert.mjs 192.168.1.52')
  process.exit(2)
}

mkdirSync(OUT, { recursive: true })
const key = path.join(OUT, 'localhost.key')
const crt = path.join(OUT, 'localhost.crt')
if (existsSync(crt) && existsSync(key)) {
  console.log(`已存在证书：${crt}`)
  console.log('如需重新生成，请先删除 .certs 目录。')
} else {
  const subj = '/CN=stock-screener-local/O=Personal Dev'
  const san = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`), 'IP:127.0.0.1'].join(',')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '825', '-nodes', '-subj', subj, '-addext', `subjectAltName=${san}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', key, '-out', crt], { stdio: 'inherit' })
  console.log(`已生成证书：${crt}`)
}
console.log(`包含的地址：localhost, ${ips.join(', ')}`)
console.log('\n接下来：')
console.log('  1. 电脑上启动 HTTPS 开发服务：HTTPS=1 npm run dev');
console.log('  2. iPhone 与电脑连接同一个 Wi-Fi，用 Safari 打开 https://<电脑IP>:5173/并按提示信任证书（见 docs/dev/01-核心闭环交付说明.md）。')
