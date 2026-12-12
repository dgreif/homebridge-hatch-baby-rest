import { describe, expect, it, vi } from 'vitest'
import { BehaviorSubject, firstValueFrom } from 'rxjs'
import { RestBaby } from '../rest-baby.ts'
import type { RestClient } from '../rest-client.ts'
import {
  asIotClient,
  createFakeIotClient,
  testDeviceInfo,
  testThingName,
} from './fake-iot-client.ts'

function createRestBaby() {
  const client = createFakeIotClient(),
    restBaby = new RestBaby(
      testDeviceInfo,
      new BehaviorSubject(asIotClient(client)),
      {} as RestClient,
    )
  return { client, restBaby }
}

describe('RestBaby', () => {
  it('maps shadow color and volume into HomeKit values', async () => {
    const { client, restBaby } = createRestBaby()
    await client.simulateConnect()
    client.emit('foreignStateChange', testThingName, '', {
      state: {
        reported: {
          current: {
            color: { r: 65535, g: 0, b: 0, w: 0, i: 32768 },
            sound: { v: 16384 },
          },
        },
        desired: {},
      },
    })

    await expect(firstValueFrom(restBaby.onBrightness)).resolves.toBe(50)
    await expect(firstValueFrom(restBaby.onHue)).resolves.toBe(0)
    await expect(firstValueFrom(restBaby.onSaturation)).resolves.toBe(100)
    await expect(firstValueFrom(restBaby.onVolume)).resolves.toBe(25)

    client.emit('foreignStateChange', testThingName, '', {
      state: {
        reported: { current: { color: { r: 0, g: 0, b: 0, w: 0 } } },
        desired: {},
      },
    })
    await expect(firstValueFrom(restBaby.onBrightness)).resolves.toBe(0)
  })

  it('sends color and volume changes as IoT updates', () => {
    const { restBaby } = createRestBaby(),
      update = vi.spyOn(restBaby, 'update')

    restBaby.setHsb({ h: 0, s: 100, b: 50 })
    restBaby.setVolume(25)

    expect(update).toHaveBeenNthCalledWith(1, {
      current: {
        playing: 'remote',
        color: { r: 65535, g: 0, b: 0, w: 0, i: 32768 },
      },
    })
    expect(update).toHaveBeenNthCalledWith(2, {
      current: { sound: { v: 16384 } },
    })
  })
})
