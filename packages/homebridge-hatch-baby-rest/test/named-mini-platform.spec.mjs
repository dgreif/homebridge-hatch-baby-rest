import { it as test } from 'vitest'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as hap from '@homebridge/hap-nodejs'
import { BehaviorSubject } from 'rxjs'
import { HatchBabyRestPlatform } from '../platform.ts'
import { RestMini } from '../rest-mini.ts'
import { HatchBabyApi } from '../api.ts'
import { createFakeIotClient } from './fake-iot-client.ts'
import { RestClient } from '../rest-client.ts'
import { setHap } from '../../shared/hap.ts'
setHap(hap)
const log = Object.assign(() => {}, { debug() {}, info() {}, error() {} }),
  create = (name, id) => {
    const d = new RestMini(
      { id, name, thingName: id },
      new BehaviorSubject(createFakeIotClient()),
    )
    return d
  }
async function run(minis, opt) {
  const removed = [],
    pub = [],
    added = [],
    api = new EventEmitter()
  api.platformAccessory = hap.Accessory
  api.user = { storagePath: () => '/does-not-exist' }
  api.registerPlatformAccessories = (_a, _b, xs) => added.push(...xs)
  api.unregisterPlatformAccessories = (_a, _b, xs) => removed.push(...xs)
  api.publishExternalAccessories = (_a, xs) => pub.push(...xs)
  const fake = {
      restPluses: [],
      restMinis: minis,
      restores: [],
      restoreIots: [],
      restIots: [],
      restIotPluses: [],
      restoreV4s: [],
      restoreV5s: [],
      restBabies: [],
    },
    restore = HatchBabyApi.prototype.getDevices,
    auth = RestClient.prototype.logIn
  HatchBabyApi.prototype.getDevices = () => Promise.resolve(fake)
  RestClient.prototype.logIn = () => Promise.resolve({ token: 'fake' })
  try {
    const p = new HatchBabyRestPlatform(
      log,
      {
        email: 'fixture',
        password: 'fixture',
        appleHomeNamedMini: 'Target',
        appleHomeRetireOriginalMini: opt,
      },
      api,
    )
    for (const m of minis) {
      p.configureAccessory(new hap.Accessory(m.name, hap.uuid.generate(m.id)))
    }
    await p.connectToApi()
    return { removed, pub, added }
  } finally {
    HatchBabyApi.prototype.getDevices = restore
    RestClient.prototype.logIn = auth
  }
}
test('retirement requires explicit opt-in, a unique exact Mini, and preserves the existing receiver UUID', async () => {
  const a = create('Target', 'test-target-1'),
    b = create('Other', 'test-other-1'),
    additive = await run([a, b], false),
    retire = await run([a, b], true)
  assert.equal(additive.pub.length, 1)
  assert.deepEqual(additive.removed, [])
  assert.equal(retire.pub.length, 1)
  assert.equal(retire.pub[0].UUID, additive.pub[0].UUID)
  assert.deepEqual(
    retire.removed.map((x) => x.UUID),
    [hap.uuid.generate(a.id)],
  )
  assert.deepEqual(retire.added, [])
  const duplicate = await run([a, create('Target', 'test-target-2'), b], true)
  assert.deepEqual(duplicate.removed, [])
  assert.deepEqual(duplicate.pub, [])
})
