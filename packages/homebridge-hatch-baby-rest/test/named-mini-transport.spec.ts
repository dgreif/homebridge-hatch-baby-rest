import { BehaviorSubject } from 'rxjs'
import { describe, expect, it } from 'vitest'
import { RestMini } from '../rest-mini.ts'
import { RestMiniAudioTrack } from '../../shared/hatch-sleep-types.ts'
import {
  asIotClient,
  createFakeIotClient,
  testDeviceInfo,
  testThingName,
} from './fake-iot-client.ts'

describe('opt-in Rest Mini transport', () => {
  it('does not dispatch before registration or replay a disconnected action', async () => {
    const client = createFakeIotClient(),
      original = new BehaviorSubject(asIotClient(client)),
      mini = new RestMini(testDeviceInfo, original)
    expect(await mini.tryNamedAudioPlaying(true)).toBe(false)
    await client.simulateConnect()
    expect(client.updates).toEqual([])
    expect(await mini.tryNamedAudioPlaying(true)).toBe(true)
    expect(client.updates).toHaveLength(1)
    client.emit('offline')
    expect(await mini.tryNamedVolume(80)).toBe(false)
    const replacement = createFakeIotClient()
    original.next(asIotClient(replacement))
    await replacement.simulateConnect()
    expect(replacement.updates).toEqual([])
    expect(await mini.tryNamedAudioTrack(RestMiniAudioTrack.Rain)).toBe(true)
    expect(replacement.updates).toHaveLength(1)
  })

  it('ignores desired echo, wrong thing, and reports from a superseded client', async () => {
    const old = createFakeIotClient(),
      client = new BehaviorSubject(asIotClient(old)),
      mini = new RestMini(testDeviceInfo, client),
      observed: unknown[] = [],
      sub = mini.onReportedState.subscribe((s) => observed.push(s))
    await old.simulateConnect()
    const update = { current: { playing: 'remote' } }
    old.emit('foreignStateChange', testThingName, 'update', {
      state: { desired: update },
    })
    old.emit('foreignStateChange', 'other-thing', 'update', {
      state: { reported: update },
    })
    const replacement = createFakeIotClient()
    client.next(asIotClient(replacement))
    old.emit('foreignStateChange', testThingName, 'update', {
      state: { reported: update },
    })
    expect(observed).toEqual([{}])
    await replacement.simulateConnect()
    replacement.emit('foreignStateChange', testThingName, 'update', {
      state: { reported: update },
    })
    expect(observed).toEqual([{}, {}, update])
    sub.unsubscribe()
  })
})
