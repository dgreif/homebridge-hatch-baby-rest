import type { PlatformAccessory } from 'homebridge'
import type { RestMini } from './rest-mini.ts'
import { filter, firstValueFrom, timeout } from 'rxjs'
import { hap } from '../shared/hap.ts'
import { logInfo } from '../shared/util.ts'
import {
  RestMiniAudioTrack as track,
  type RestMiniState,
} from '../shared/hatch-sleep-types.ts'
import { convertToPercentage } from './iot-device.ts'
export const miniTracks: ReadonlyArray<readonly [track, string]> = [
  [track.None, 'No Sound'],
  [track.WhiteNoise, 'White Noise'],
  [track.Ocean, 'Ocean'],
  [track.Rain, 'Rain'],
  [track.Water, 'Water'],
  [track.Wind, 'Wind'],
  [track.Birds, 'Birds'],
  [track.Dryer, 'Dryer'],
  [track.Heartbeat, 'Heartbeat'],
]
const valid = new Set<number>(miniTracks.map(([id]) => id)),
  isTrack = (id: unknown): id is track =>
    typeof id === 'number' && valid.has(id)
export function configureNamedRestMini(
  device: RestMini,
  accessory: PlatformAccessory,
  { timeoutMs = 7200 } = {},
) {
  const { Service: S, Characteristic: C, HAPStatus: H } = hap,
    receiver = accessory.addService(S.Television, 'Sounds', 'rest-mini-sounds')
  receiver.setPrimaryService(true)
  receiver.setCharacteristic(C.ConfiguredName, accessory.displayName)
  receiver.setCharacteristic(
    C.SleepDiscoveryMode,
    C.SleepDiscoveryMode.ALWAYS_DISCOVERABLE,
  )
  const order: Buffer[] = []
  for (const [id, label] of miniTracks) {
    const input = accessory.addService(
      S.InputSource,
      label,
      `rest-mini-track-${id}`,
    )
    input.setCharacteristic(C.Identifier, id)
    input.setCharacteristic(C.ConfiguredName, label)
    input.setCharacteristic(C.InputSourceType, C.InputSourceType.APPLICATION)
    input.setCharacteristic(C.IsConfigured, C.IsConfigured.CONFIGURED)
    input.setCharacteristic(
      C.CurrentVisibilityState,
      C.CurrentVisibilityState.SHOWN,
    )
    input.setCharacteristic(
      C.TargetVisibilityState,
      C.TargetVisibilityState.SHOWN,
    )
    receiver.addLinkedService(input)
    const bytes = Buffer.alloc(6)
    bytes[0] = 1
    bytes[1] = 4
    bytes.writeUInt32LE(id, 2)
    if (order.length) order.push(Buffer.from([0, 0]))
    order.push(bytes)
  }
  receiver.setCharacteristic(
    C.DisplayOrder,
    Buffer.concat(order).toString('base64'),
  )
  const slider = accessory.addService(S.Fanv2, 'Volume', 'rest-mini-volume')
  receiver.addLinkedService(slider)
  const power = receiver.getCharacteristic(C.Active),
    selection = receiver.getCharacteristic(C.ActiveIdentifier),
    speed = slider.getCharacteristic(C.RotationSpeed),
    fan = slider.getCharacteristic(C.Active),
    current = slider.getCharacteristic(C.CurrentFanState)
  speed.setProps({ minValue: 0, maxValue: 100, minStep: 1 })
  const playing = (s: RestMiniState | undefined) =>
      typeof s?.current?.playing === 'string' && s.current.playing !== 'none',
    sound = (s: RestMiniState | undefined) => s?.current?.sound?.id,
    actualVolume = (s: RestMiniState | undefined) =>
      Number.isFinite(s?.current?.sound?.v)
        ? convertToPercentage(s!.current.sound.v)
        : undefined
  let state: RestMiniState | undefined,
    pending = false
  const active = () => (playing(state) ? C.Active.ACTIVE : C.Active.INACTIVE),
    selected = () => {
      const id = sound(state)
      return playing(state) && isTrack(id) ? id : track.None
    },
    visibleVolume = () => (playing(state) ? (actualVolume(state) ?? 0) : 0),
    fanState = () =>
      !playing(state)
        ? C.CurrentFanState.INACTIVE
        : visibleVolume() > 0
          ? C.CurrentFanState.BLOWING_AIR
          : C.CurrentFanState.IDLE,
    refresh = () => {
      power.updateValue(active())
      selection.updateValue(selected())
      speed.updateValue(visibleVolume())
      fan.updateValue(active())
      current.updateValue(fanState())
    }
  device.onReportedState.subscribe((s) => {
    state = s
    refresh()
  })
  refresh()
  async function verified(
    kind: string,
    predicate: (s: RestMiniState) => boolean,
    command: () => Promise<boolean>,
  ) {
    if (typeof state?.current?.playing !== 'string') {
      throw H.SERVICE_COMMUNICATION_FAILURE
    }
    if (pending) throw H.RESOURCE_BUSY
    if (predicate(state)) return
    pending = true
    let dispatched = false
    const completion = firstValueFrom(
      device.onReportedState.pipe(
        filter((s) => dispatched && predicate(s)),
        timeout({ first: timeoutMs }),
      ),
    )
    // Attach the handler before invoking the immediate, non-queued update.
    completion.catch(() => {})
    try {
      dispatched = true
      if (!(await command())) throw H.SERVICE_COMMUNICATION_FAILURE
      await completion
      logInfo(`${device.name}: Mini ${kind} confirmed by reported device state`)
    } catch {
      throw H.SERVICE_COMMUNICATION_FAILURE
    } finally {
      pending = false
    }
  }
  power.onGet(active).onSet(async (v) => {
    if (v !== C.Active.ACTIVE && v !== C.Active.INACTIVE) {
      throw H.INVALID_VALUE_IN_REQUEST
    }
    const wanted = v === C.Active.ACTIVE
    await verified(
      'power',
      (s) => typeof s?.current?.playing === 'string' && playing(s) === wanted,
      () => device.tryNamedAudioPlaying(wanted),
    )
  })
  receiver.getCharacteristic(C.RemoteKey).onSet(() => {
    throw H.NOT_ALLOWED_IN_CURRENT_STATE
  })
  selection.onGet(selected).onSet(async (id) => {
    if (!isTrack(id)) throw H.INVALID_VALUE_IN_REQUEST
    if (id === track.None) {
      await verified(
        'sound stopped',
        (s) => s?.current?.playing === 'none',
        () => device.tryNamedAudioPlaying(false),
      )
    } else {
      await verified(
        'named sound',
        (s) => playing(s) && sound(s) === id,
        () => device.tryNamedAudioTrack(id),
      )
    }
  })
  fan.onGet(active).onSet((v) => {
    if (v !== active()) throw H.NOT_ALLOWED_IN_CURRENT_STATE
  })
  current.onGet(fanState)
  speed.onGet(visibleVolume).onSet(async (v) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100) {
      throw H.INVALID_VALUE_IN_REQUEST
    }
    if (!playing(state)) throw H.NOT_ALLOWED_IN_CURRENT_STATE
    await verified(
      'volume',
      (s) => playing(s) && actualVolume(s) === v,
      () => device.tryNamedVolume(v),
    )
  })
}
