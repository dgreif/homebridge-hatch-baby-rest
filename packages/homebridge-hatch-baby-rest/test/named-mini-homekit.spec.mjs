import { it as test } from 'vitest'
import assert from 'node:assert/strict'
import * as hap from '@homebridge/hap-nodejs'
import { BehaviorSubject } from 'rxjs'
import { configureNamedRestMini, miniTracks } from '../named-rest-mini.ts'
import { setHap } from '../../shared/hap.ts'
setHap(hap)
const { Service: S, Characteristic: C, HAPStatus } = hap,
  snapshot = (playing, id = 10126, v = 0) => ({
    current: { playing, sound: { id, v } },
  })
function fixture() {
  const feed = new BehaviorSubject(snapshot('none')),
    writes = [],
    d = {
      name: 'Test Rest Mini',
      onReportedState: feed,
      tryNamedAudioPlaying(on) {
        const s = feed.value.current
        writes.push(['play', on])
        feed.next(snapshot(on ? 'remote' : 'none', s.sound.id, s.sound.v))
        return Promise.resolve(true)
      },
      tryNamedAudioTrack(id) {
        const s = feed.value.current
        writes.push(['track', id])
        feed.next(snapshot('remote', id, s.sound.v))
        return Promise.resolve(true)
      },
      tryNamedVolume(v) {
        const s = feed.value.current
        writes.push(['volume', v])
        feed.next(snapshot(s.playing, s.sound.id, Math.ceil((v * 65535) / 100)))
        return Promise.resolve(true)
      },
    },
    a = new hap.Accessory('Test Mini', hap.uuid.generate('fixture'))
  configureNamedRestMini(d, a, { timeoutMs: 50 })
  const t = a.getService(S.Television),
    f = a.getService(S.Fanv2)
  return { d, a, t, f, writes, feed }
}
test('actual services: one receiver with Mini-specific named tracks, volume, and no light', () => {
  const { a, t, f } = fixture()
  assert.ok(t.isPrimaryService)
  assert.equal(t.linkedServices.length, 10)
  assert.ok(t.linkedServices.includes(f))
  assert.equal(a.getService(S.Lightbulb), undefined)
  assert.deepEqual(
    miniTracks.map((x) => x[1]),
    [
      'No Sound',
      'White Noise',
      'Ocean',
      'Rain',
      'Water',
      'Wind',
      'Birds',
      'Dryer',
      'Heartbeat',
    ],
  )
})
test('explicit power, named track and exact range volume use only the matching cloud command; No Sound stops', async () => {
  const { f, t, feed, writes } = fixture()
  assert.equal(await t.getCharacteristic(C.Active).handleGetRequest(), 0)
  await t.getCharacteristic(C.Active).handleSetRequest(1)
  await t.getCharacteristic(C.ActiveIdentifier).handleSetRequest(10130)
  await f.getCharacteristic(C.RotationSpeed).handleSetRequest(100)
  await t.getCharacteristic(C.ActiveIdentifier).handleSetRequest(0)
  assert.deepEqual(writes, [
    ['play', true],
    ['track', 10130],
    ['volume', 100],
    ['play', false],
  ])
  assert.equal(feed.value.current.playing, 'none')
  assert.equal(
    await t.getCharacteristic(C.ActiveIdentifier).handleGetRequest(),
    0,
  )
})
test('does not treat an unreported command as successful and releases the control for retry', async () => {
  const { d, t, writes } = fixture(),
    old = d.tryNamedAudioPlaying.bind(d)
  d.tryNamedAudioPlaying = (on) => {
    writes.push(['dropped', on])
    return Promise.resolve(true)
  }
  const p = t.getCharacteristic(C.Active).handleSetRequest(1)
  await assert.rejects(p, (e) => e === HAPStatus.SERVICE_COMMUNICATION_FAILURE)
  d.tryNamedAudioPlaying = old
  await t.getCharacteristic(C.Active).handleSetRequest(1)
  assert.deepEqual(writes, [
    ['dropped', true],
    ['play', true],
  ])
})
