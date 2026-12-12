import { afterEach, describe, expect, it, vi } from 'vitest'
import { BehaviorSubject } from 'rxjs'
import type { CharacteristicValue, HAP, PlatformAccessory } from 'homebridge'
import { setHap } from '../../shared/hap.ts'
import { RestBabyAccessory } from '../rest-baby-accessory.ts'
import type { RestBaby } from '../rest-baby.ts'

const Service = {
    AccessoryInformation: 'AccessoryInformation',
    Fan: 'Fan',
    Lightbulb: 'Lightbulb',
    Speaker: 'Speaker',
    Switch: 'Switch',
  },
  Characteristic = {
    Brightness: 'Brightness',
    FirmwareRevision: 'FirmwareRevision',
    Hue: 'Hue',
    Manufacturer: 'Manufacturer',
    Model: 'Model',
    Name: 'Name',
    On: 'On',
    RotationSpeed: 'RotationSpeed',
    Saturation: 'Saturation',
    SerialNumber: 'SerialNumber',
  }

class FakeCharacteristic {
  setHandler?: (value: CharacteristicValue, callback: () => void) => void

  on(_event: string, handler: typeof this.setHandler) {
    this.setHandler = handler
    return this
  }

  updateValue(_value: unknown) {
    return this
  }
}

class FakeService {
  private characteristics = new Map<unknown, FakeCharacteristic>()

  getCharacteristic(characteristic: unknown) {
    let result = this.characteristics.get(characteristic)
    if (!result) {
      result = new FakeCharacteristic()
      this.characteristics.set(characteristic, result)
    }
    return result
  }

  setPrimaryService(_isPrimary: boolean) {}
}

function createAccessory() {
  const services = new Map<unknown, FakeService>(),
    accessory = {
      context: {},
      getService: (service: unknown) => services.get(service),
      addService: (service: unknown) => {
        const newService = new FakeService()
        services.set(service, newService)
        return newService
      },
      removeService: vi.fn(),
    }

  return { accessory: accessory as unknown as PlatformAccessory, services }
}

describe('RestBabyAccessory', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('logs routine activation failures from the Switch setter', async () => {
    const error = new Error('Routine request failed'),
      errorLogger = vi.spyOn(console, 'error').mockImplementation(() => {}),
      { accessory, services } = createAccessory(),
      restBaby = {
        name: 'Hatch Baby',
        macAddress: 'aa:bb:cc:dd:ee:ff',
        model: 'Hatch Baby',
        onBrightness: new BehaviorSubject(0),
        onHue: new BehaviorSubject(0),
        onSaturation: new BehaviorSubject(0),
        onVolume: new BehaviorSubject(0),
        onSomeContentPlaying: new BehaviorSubject(false),
        turnOnRoutine: vi.fn().mockRejectedValue(error),
        turnOff: vi.fn(),
        setHsb: vi.fn(),
        setVolume: vi.fn(),
      } as unknown as RestBaby

    setHap({ Service, Characteristic } as unknown as HAP)
    new RestBabyAccessory(restBaby, accessory)

    const onSetter = services
      .get(Service.Switch)
      ?.getCharacteristic(Characteristic.On).setHandler
    if (!onSetter) {
      throw new Error('Switch On setter was not registered')
    }

    const callback = vi.fn()
    onSetter(true, callback)

    expect(callback).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(errorLogger).toHaveBeenCalledWith(error))
    expect(errorLogger).toHaveBeenCalledWith(
      'Failed to turn on first routine for Hatch Baby',
    )
  })
})
