import { EventEmitter } from 'node:events'
import * as hap from '@homebridge/hap-nodejs'
import type { PlatformAccessory } from 'homebridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setHap } from '../../shared/hap.ts'
import { AudioTrack, audioTracks } from '../../shared/hatch-sleep-types.ts'
import { LightAndSoundMachineAccessory } from '../../shared/light-and-sound-machine.ts'
import { RestCommand } from '../../shared/rest-commands.ts'
import { parseFeedbackBuffer } from '../feedback.ts'
import { Rest } from '../rest.ts'

// Load the production Rest class without loading Noble's native Bluetooth code.
vi.mock('module', async (importOriginal) => {
  const original = await importOriginal<typeof import('module')>()
  return {
    ...original,
    createRequire: (url: string) => (id: string) =>
      id === '@abandonware/noble'
        ? Object.assign(new EventEmitter(), { state: 'poweredOff' })
        : original.createRequire(url)(id),
  }
})

const restoreListeners: (() => void)[] = []

function setup(cached = false) {
  const knownListeners = process.listeners('SIGINT'),
    rest = new Rest('Mock Rest', '00:11:22:33:44:55'),
    send = vi.spyOn(rest, 'setCommand').mockResolvedValue(undefined)
  for (const listener of process.listeners('SIGINT')) {
    if (!knownListeners.includes(listener)) {
      restoreListeners.push(() => process.removeListener('SIGINT', listener))
    }
  }

  const { Characteristic: C, Service: S } = hap,
    accessory = Object.assign(
      new hap.Accessory('Mock Rest', hap.uuid.generate('mock-rest')),
      { context: { h: 120, s: 25, b: cached ? 45 : 0 } },
    )
  if (cached) {
    accessory.addService(S.Switch, 'Mock Rest').updateCharacteristic(C.On, true)
    accessory
      .addService(S.Lightbulb, 'Mock Rest Light')
      .updateCharacteristic(C.On, true)
    accessory
      .addService(S.Fan, 'Mock Rest Audio Track')
      .updateCharacteristic(C.On, true)
  }
  new LightAndSoundMachineAccessory(
    rest,
    accessory as unknown as PlatformAccessory,
  )

  const power = accessory.getService(S.Switch)!.getCharacteristic(C.On),
    light = accessory.getService(S.Lightbulb)!.getCharacteristic(C.On),
    sound = accessory.getService(S.Fan)!.getCharacteristic(C.On),
    brightness = accessory
      .getService(S.Lightbulb)!
      .getCharacteristic(C.Brightness),
    track = accessory.getService(S.Fan)!.getCharacteristic(C.RotationSpeed),
    volume = accessory.getService(S.Speaker)!.getCharacteristic(C.Volume)

  function report(
    powered: boolean,
    level = 83,
    audioTrack: number = AudioTrack.RockABye,
  ) {
    rest.onFeedback.next(
      parseFeedbackBuffer(
        Buffer.from([
          0x43,
          254,
          254,
          254,
          level,
          0x53,
          audioTrack,
          73,
          0x50,
          powered ? 1 : 0,
        ]),
      ),
    )
  }

  return { power, light, sound, brightness, track, volume, report, send }
}

beforeEach(() => {
  setHap(hap)
  vi.useFakeTimers()
})

afterEach(() => {
  for (const restore of restoreListeners.splice(0)) restore()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Bluetooth Rest power and tile state', () => {
  it('marks both tiles off after master Off is reported, even with retained brightness and track', async () => {
    const { power, light, sound, brightness, track, volume, report, send } =
      setup()
    report(true)
    expect([power.value, light.value, sound.value]).toEqual([true, true, true])
    await power.handleSetRequest(false)
    expect([light.value, sound.value]).toEqual([true, true])
    report(false)
    expect([power.value, light.value, sound.value]).toEqual([
      false,
      false,
      false,
    ])
    expect([brightness.value, track.value, volume.value]).toEqual([
      32,
      audioTracks.indexOf(AudioTrack.RockABye),
      29,
    ])
    expect([
      await light.handleGetRequest(),
      await sound.handleGetRequest(),
    ]).toEqual([false, false])
    await vi.advanceTimersByTimeAsync(1000)
    expect(send.mock.calls).toEqual([[RestCommand.SetPower, 0]])
  })

  it('sets cached tiles to off at startup without replaying settings', async () => {
    const { power, light, sound, send } = setup(true)
    expect([power.value, light.value, sound.value]).toEqual([
      false,
      false,
      false,
    ])
    await vi.advanceTimersByTimeAsync(1000)
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps both tiles off through further positive levels and tracks while the master is off', async () => {
    const { light, sound, report, send } = setup(),
      transitions = vi.fn()
    light.on('change', transitions)
    sound.on('change', transitions)
    report(false)
    report(false, 200, AudioTrack.Rain)
    expect([light.value, sound.value]).toEqual([false, false])
    expect(transitions).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(send).not.toHaveBeenCalled()
  })

  it('reflects an off report even without an Apple Home command', async () => {
    const { light, sound, report, send } = setup()
    report(true)
    report(false)
    expect([light.value, sound.value]).toEqual([false, false])
    await vi.advanceTimersByTimeAsync(1000)
    expect(send).not.toHaveBeenCalled()
  })

  it('does not resurrect previous tile state on a new on report with zero brightness or no track', async () => {
    const { power, light, sound, report, send } = setup()
    report(true)
    report(false)
    await power.handleSetRequest(true)
    expect([light.value, sound.value]).toEqual([false, false])
    report(true, 0, AudioTrack.None)
    expect([power.value, light.value, sound.value]).toEqual([
      true,
      false,
      false,
    ])
    await vi.advanceTimersByTimeAsync(1000)
    expect(send.mock.calls).toEqual([[RestCommand.SetPower, 1]])
  })

  it('uses each currently reported channel independently when master power is on', () => {
    const { light, sound, report, send } = setup()
    report(false)
    report(true, 0)
    expect([light.value, sound.value]).toEqual([false, true])
    report(true, 83, AudioTrack.None)
    expect([light.value, sound.value]).toEqual([true, false])
    report(true)
    expect([light.value, sound.value]).toEqual([true, true])
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves explicit light, sound, audio track, and speaker volume commands', async () => {
    const { light, sound, brightness, track, volume, report, send } = setup()
    report(true)
    await light.handleSetRequest(false)
    await vi.advanceTimersByTimeAsync(100)
    await light.handleSetRequest(true)
    await vi.advanceTimersByTimeAsync(100)
    await brightness.handleSetRequest(40)
    await vi.advanceTimersByTimeAsync(100)
    await sound.handleSetRequest(false)
    await track.handleSetRequest(audioTracks.indexOf(AudioTrack.Rain))
    await volume.handleSetRequest(25)
    expect(send.mock.calls).toEqual([
      [RestCommand.SetColor, expect.objectContaining({ a: 0 })],
      [RestCommand.SetColor, expect.objectContaining({ a: 81 })],
      [RestCommand.SetColor, expect.objectContaining({ a: 102 })],
      [RestCommand.SetTrackNumber, AudioTrack.None],
      [RestCommand.SetTrackNumber, AudioTrack.Rain],
      [RestCommand.SetVolume, 63],
    ])
  })
})
