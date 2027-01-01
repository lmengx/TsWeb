import { addWorld, install, stageUpdate, start } from './deployment.js'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const [action, dir, plan, gateway] = process.argv.slice(2)
if (!dir)
  throw Error(
    'node setup.js install <独立目录> <世界配置> <面板数据目录> 或 start / stage / update / status / stop <独立目录>',
  )
const home = path.resolve(dir)
if (action === 'add') {
  console.log(await addWorld(path.resolve(plan), home, path.resolve(gateway)))
  console.log('请先启动新增子服，再启动维度并在高级管理验证启用')
} else if (action === 'install') {
  console.log(await install(path.resolve(plan), home, path.resolve(gateway)))
  console.log('请启动各子服，再运行 node setup.js start ' + JSON.stringify(home))
} else if (action === 'start') console.log('监控进程', start(home))
else if (action === 'stage') console.log(await stageUpdate(home))
else {
  const file = pathToFileURL(path.join(home, 'manage.mjs'))
  const rpc = await (await import(file)).connect(file)
  if (action === 'update') {
    const { epoch: expectedEpoch } = await rpc('status')
    const version = await stageUpdate(home)
    console.log(await rpc('reload', { version, expectedEpoch, operationId: crypto.randomUUID() }))
  } else if (['stop', 'status', 'bridges'].includes(action)) console.log(await rpc(action))
  else throw Error('未知操作')
}
