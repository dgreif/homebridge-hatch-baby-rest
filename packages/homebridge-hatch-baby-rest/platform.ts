import { ApiConfig, HatchBabyApi } from './api.ts'
import { hap, isTestHomebridge } from '../shared/hap.ts'
import { delay, logInfo, useLogger } from '../shared/util.ts'
import { LightAndSoundMachineAccessory } from '../shared/light-and-sound-machine.ts'
import { SoundMachineAccessory } from '../shared/sound-machine.ts'
import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge'
import { RestoreAccessory } from './restore-accessory.ts'
import { RestIot } from './rest-iot.ts'
import { Restore } from './restore.ts'
import { RestBaby } from './rest-baby.ts'
import { RestBabyAccessory } from './rest-baby-accessory.ts'

export const pluginName = 'homebridge-hatch-baby-rest'
export const platformName = 'HatchBabyRest'

const initialConnectRetryDelay = 30 * 1000,
  maxConnectRetryDelay = 10 * 60 * 1000

export class HatchBabyRestPlatform implements DynamicPlatformPlugin {
  public log
  public config
  public api
  private readonly homebridgeAccessories: {
    [uuid: string]: PlatformAccessory
  } = {}

  constructor(log: Logging, config: PlatformConfig & ApiConfig, api: API) {
    this.log = log
    this.config = config
    this.api = api
    useLogger({
      logInfo(message) {
        log.info(message)
      },
      logError(message) {
        log.error(message)
      },
    })

    if (!config) {
      this.log.info('No configuration found for platform HatchBabyRest')
      return
    }

    this.api.on('didFinishLaunching', () => {
      this.log.debug('didFinishLaunching')
      this.connectToApiWithRetry().catch((e) => {
        this.log.error('Error connecting to API')
        this.log.error(e)
      })
    })

    this.homebridgeAccessories = {}
  }

  private async connectToApiWithRetry() {
    let retryDelay = initialConnectRetryDelay

    for (;;) {
      try {
        await this.connectToApi()
        return
      } catch (e) {
        // The rest client only retries network-level failures - an HTTP
        // error response at boot (e.g. a 429 from login, or a 5xx from the
        // Hatch API) lands here. Without a retry, cached accessories would
        // sit in HomeKit responding to nothing until homebridge is restarted
        this.log.error('Error connecting to API')
        this.log.error(e as unknown as string)
        this.log.error(
          `Retrying connection in ${Math.round(retryDelay / 1000)}s`,
        )
        await delay(retryDelay)
        retryDelay = Math.min(retryDelay * 2, maxConnectRetryDelay)
      }
    }
  }

  configureAccessory(accessory: PlatformAccessory) {
    logInfo(
      `Configuring cached accessory ${accessory.UUID} ${accessory.displayName}`,
      this.config.reduceLogging,
    )
    this.log.debug('%j', accessory)
    this.homebridgeAccessories[accessory.UUID] = accessory
  }

  async connectToApi() {
    const hatchBabyApi =
        this.config.email && this.config.password
          ? new HatchBabyApi(this.config)
          : undefined,
      {
        restPluses,
        restMinis,
        restores,
        restoreIots,
        restIots,
        restIotPluses,
        restoreV4s,
        restoreV5s,
        restBabies,
      } = hatchBabyApi
        ? await hatchBabyApi.getDevices()
        : {
            restPluses: [],
            restMinis: [],
            restores: [],
            restIots: [],
            restIotPluses: [],
            restoreIots: [],
            restoreV4s: [],
            restoreV5s: [],
            restBabies: [],
          },
      { api } = this,
      cachedAccessoryIds = Object.keys(this.homebridgeAccessories),
      platformAccessories: PlatformAccessory[] = [],
      activeAccessoryIds: string[] = [],
      debugPrefix = isTestHomebridge ? 'TEST ' : '',
      devices = [
        ...restPluses,
        ...restMinis,
        ...restIots,
        ...restIotPluses,
        ...restores,
        ...restoreIots,
        ...restoreV4s,
        ...restoreV5s,
        ...restBabies,
      ]

    logInfo('Configuring Hatch Devices:', this.config.reduceLogging)

    if (devices.length) {
      const countByModel = devices.reduce(
        (acc, device) => {
          const model = device.model
          acc[model] = (acc[model] || 0) + 1
          return acc
        },
        {} as Record<string, number>,
      )

      Object.entries(countByModel).forEach(([model, count]) => {
        logInfo(`  ${model}: ${count}`, this.config.reduceLogging)
      })
    } else {
      this.log.info('  No supported devices found')
    }

    const reduceLogging = Boolean(this.config.reduceLogging)
    devices.forEach((device) => {
      const id = device.id,
        uuid = hap.uuid.generate(debugPrefix + id),
        displayName = debugPrefix + device.name,
        createHomebridgeAccessory = () => {
          const accessory = new api.platformAccessory(
            displayName,
            uuid,
            hap.Categories.LIGHTBULB,
          )

          this.log.info(`Adding new Hatch ${device.model} - ${displayName}`)
          platformAccessories.push(accessory)

          return accessory
        },
        homebridgeAccessory =
          this.homebridgeAccessories[uuid] || createHomebridgeAccessory()

      if (device instanceof RestBaby) {
        new RestBabyAccessory(device, homebridgeAccessory, reduceLogging)
      } else if (device instanceof Restore || device instanceof RestIot) {
        new RestoreAccessory(device, homebridgeAccessory, reduceLogging)
      } else if ('onBrightness' in device) {
        new LightAndSoundMachineAccessory(
          device,
          homebridgeAccessory,
          reduceLogging,
        )
      } else {
        new SoundMachineAccessory(device, homebridgeAccessory)
      }

      this.homebridgeAccessories[uuid] = homebridgeAccessory
      activeAccessoryIds.push(uuid)
    })

    if (platformAccessories.length) {
      api.registerPlatformAccessories(
        pluginName,
        platformName,
        platformAccessories,
      )
    }

    const staleAccessories = cachedAccessoryIds
      .filter((cachedId) => !activeAccessoryIds.includes(cachedId))
      .map((id) => this.homebridgeAccessories[id])

    staleAccessories.forEach((staleAccessory) => {
      this.log.info(
        `Removing stale cached accessory ${staleAccessory.UUID} ${staleAccessory.displayName}`,
      )
    })

    if (staleAccessories.length) {
      this.api.unregisterPlatformAccessories(
        pluginName,
        platformName,
        staleAccessories,
      )
    }
  }
}
