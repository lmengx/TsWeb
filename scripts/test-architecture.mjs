#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directories = ['client/test', ...['accounts', 'servers', 'market', 'anti-cheat', 'base', 'init'].map(name => `plugins/${name}/test`)]
const files = []
for (const directory of directories) {
  for (const name of (await fs.readdir(path.join(root, directory))).sort()) if (name.endsWith('.test.mjs')) files.push(`${directory}/${name}`)
}
async function run(args) {
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true })
    child.once('error', reject)
    child.once('exit', code => resolve(code))
  })
  if (code !== 0) process.exit(code || 1)
}
await run(['scripts/check-access.mjs'])
await run(['--test', ...files])
