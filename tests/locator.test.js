import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { test } from 'node:test'
import { rconLocator, rconSettings } from '../orchestrator/locator.js'
import { tempDir } from './helpers.js'

/** A server that speaks just enough RCON. */
async function fakeRcon(t, password, answer) {
  const commands = []
  const server = net.createServer(sock => {
    sock.on('error', () => {})
    sock.on('data', d => {
      const id = d.readInt32LE(4), type = d.readInt32LE(8), body = d.toString('utf8', 12, d.length - 2)
      const ok = type !== 3 || body === password
      if (type === 2) commands.push(body)
      const text = Buffer.from(type === 2 ? answer(body) : '')
      const out = Buffer.alloc(14 + text.length)
      out.writeInt32LE(10 + text.length, 0)
      out.writeInt32LE(ok ? id : -1, 4)
      out.writeInt32LE(type === 3 ? 2 : 0, 8)
      text.copy(out, 12)
      sock.write(out)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { port: server.address().port, commands }
}

test('reads a position from the server, and nothing but a position', async t => {
  const { port, commands } = await fakeRcon(t, 'pw', c => (/Nobody/.test(c) ? 'No entity was found' : /Pos$/.test(c)
    ? 'Player1 has the following entity data: [12.5d, 71.0d, -5.25d]' : 'Player1 has the following entity data: "minecraft:overworld"'))
  const locate = rconLocator({ port, password: 'pw' })
  assert.deepEqual(await locate('Player1'), { pos: [12.5, 71, -5.25], dim: 'overworld' })
  assert.equal(await locate('Nobody'), null)
  const n = commands.length
  assert.equal(await locate('a run kill @a'), null)
  assert.equal(await locate('@a'), null)
  assert.equal(commands.length, n)
  assert.equal(await rconLocator({ port, password: 'wrong' })('Player1'), null)
  assert.equal(await rconLocator(null)('Player1'), null)
})

test('takes port and password from server.properties, only when RCON is on', t => {
  const file = path.join(tempDir(t), 'server.properties')
  writeFileSync(file, 'enable-rcon=true\nrcon.port=25599\nrcon.password=a=b\n')
  assert.deepEqual(rconSettings(file), { port: 25599, password: 'a=b' })
  writeFileSync(file, 'enable-rcon=false\nrcon.password=x\n')
  assert.equal(rconSettings(file), null)
  assert.equal(rconSettings(''), null)
})
