import { afterEach, describe, expect, it, vi } from 'vitest'
import { BehaviorSubject } from 'rxjs'
import type { CharacteristicValue, HAP, PlatformAccessory } from 'homebridge'
import { setHap } from '../../shared/hap.ts'
import { useLogger } from '../../shared/util.ts'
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

function createRestBaby() {
  return {
    name: 'Hatch Baby',
    macAddress: 'aa:bb:cc:dd:ee:ff',
    model: 'Hatch Baby',
    onBrightness: new BehaviorSubject(0),
    onHue: new BehaviorSubject(0),
    onSaturation: new BehaviorSubject(0),
    onVolume: new BehaviorSubject(0),
    onSomeContentPlaying: new BehaviorSubject(false),
    turnOnRoutine: vi.fn().mockResolvedValue(undefined),
    turnOff: vi.fn(),
    setHsb: vi.fn(),
    setVolume: vi.fn(),
  }
}

describe('RestBabyAccessory', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    useLogger({ logInfo: vi.fn(), logError: vi.fn() })
  })

  it('scopes disabled logging to one accessory instance', () => {
    const infoLogger = vi.fn(),
      disabled = createAccessory(),
      enabled = createAccessory(),
      disabledRestBaby = createRestBaby(),
      enabledRestBaby = createRestBaby()

    useLogger({ logInfo: infoLogger, logError: vi.fn() })
    setHap({ Service, Characteristic } as unknown as HAP)
    new RestBabyAccessory(
      disabledRestBaby as unknown as RestBaby,
      disabled.accessory,
      true,
    )
    new RestBabyAccessory(
      enabledRestBaby as unknown as RestBaby,
      enabled.accessory,
      false,
    )

    const disabledSetter = disabled.services
        .get(Service.Switch)
        ?.getCharacteristic(Characteristic.On).setHandler,
      enabledSetter = enabled.services
        .get(Service.Switch)
        ?.getCharacteristic(Characteristic.On).setHandler
    if (!disabledSetter || !enabledSetter) {
      throw new Error('Switch On setters were not registered')
    }

    disabledSetter(true, vi.fn())
    enabledSetter(true, vi.fn())

    expect(infoLogger).toHaveBeenCalledOnce()
    expect(infoLogger).toHaveBeenCalledWith(
      'Turning on first routine for Hatch Baby',
    )
  })

  it('logs routine activation failures from the Switch setter', async () => {
    const error = new Error('Routine request failed'),
      errorLogger = vi.fn(),
      { accessory, services } = createAccessory(),
      restBaby = createRestBaby()
    restBaby.turnOnRoutine.mockRejectedValue(error)

    useLogger({ logInfo: vi.fn(), logError: errorLogger })
    setHap({ Service, Characteristic } as unknown as HAP)
    new RestBabyAccessory(restBaby as unknown as RestBaby, accessory)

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

  it('routes light and fan changes to the device', async () => {
    vi.useFakeTimers()
    const { accessory, services } = createAccessory(),
      restBaby = createRestBaby()
    setHap({ Service, Characteristic } as unknown as HAP)
    new RestBabyAccessory(restBaby as unknown as RestBaby, accessory)

    const light = services.get(Service.Lightbulb),
      fan = services.get(Service.Fan),
      brightness = light?.getCharacteristic(
        Characteristic.Brightness,
      ).setHandler,
      hue = light?.getCharacteristic(Characteristic.Hue).setHandler,
      saturation = light?.getCharacteristic(
        Characteristic.Saturation,
      ).setHandler,
      volume = fan?.getCharacteristic(Characteristic.RotationSpeed).setHandler
    expect(brightness).toBeDefined()
    expect(hue).toBeDefined()
    expect(saturation).toBeDefined()
    expect(volume).toBeDefined()
    brightness!(40, vi.fn())
    hue!(120, vi.fn())
    saturation!(80, vi.fn())
    volume!(25, vi.fn())
    await vi.advanceTimersByTimeAsync(100)

    expect(restBaby.setHsb).toHaveBeenCalledWith({ h: 120, s: 80, b: 40 })
    expect(restBaby.setVolume).toHaveBeenCalledWith(25)
  })
})
