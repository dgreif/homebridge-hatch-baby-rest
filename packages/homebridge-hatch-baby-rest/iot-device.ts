import { RestPlusState, IotDeviceInfo } from '../shared/hatch-sleep-types.ts'
import { thingShadow as AwsIotDevice } from 'aws-iot-device-sdk'
import { BehaviorSubject, firstValueFrom, skip, Subject } from 'rxjs'
import { filter } from 'rxjs/operators'
import { delay, logDebug, logError, logInfo } from '../shared/util.ts'
import { DeepPartial } from 'ts-essentials'

function assignState<T = RestPlusState>(previousState: any, changes: any): T {
  const state = Object.assign({}, previousState)

  for (const key in changes) {
    if (typeof changes[key] === 'object') {
      state[key] = assignState(previousState[key] || {}, changes[key])
    } else {
      state[key] = changes[key]
    }
  }

  return state
}

export const MAX_IOT_VALUE = 65535

export function convertFromPercentage(percentage: number) {
  return Math.ceil((percentage / 100) * MAX_IOT_VALUE)
}

export function convertToPercentage(value: number) {
  return Math.floor((value * 100) / MAX_IOT_VALUE)
}

export class IotDevice<T> {
  private onCurrentState = new BehaviorSubject<T | null>(null)
  private reportedState = new BehaviorSubject<T | null>(null)
  readonly onReportedState = this.reportedState.pipe(
    filter((state): state is T => state !== null),
  )
  private onlineNamedControlClient?: AwsIotDevice

  // The interactive surface must never queue an action for a later connection.
  protected async tryNamedUpdate(update: DeepPartial<T>): Promise<boolean> {
    const client = this.mqttClient
    if (!client || this.onlineNamedControlClient !== client) return false
    const ready = await Promise.race([
      this.latestRegistrationOutcome,
      delay(400).then(() => false),
    ])
    if (
      !ready ||
      this.mqttClient !== client ||
      this.onlineNamedControlClient !== client
    ) {
      return false
    }
    return !!client.update(this.info.thingName, { state: { desired: update } })
  }

  private get mqttClient() {
    return this.onIotClient.getValue()
  }
  private onStatusToken = new Subject<string>()
  private previousUpdatePromise: Promise<any> = Promise.resolve()
  // Always the registration outcome of the newest client - assigned in the
  // constructor via registerMqttClient before anything can read it
  private latestRegistrationOutcome: Promise<boolean> = Promise.resolve(false)

  onState = this.onCurrentState.pipe(
    filter((state): state is T => state !== null),
  )

  get id() {
    return this.info.id
  }

  get name() {
    return this.info.name
  }

  get macAddress() {
    return this.info.macAddress
  }

  public readonly info
  public readonly onIotClient

  constructor(info: IotDeviceInfo, onIotClient: BehaviorSubject<AwsIotDevice>) {
    this.info = info
    this.onIotClient = onIotClient
    onIotClient
      .pipe(skip(1))
      .subscribe((client) => this.registerMqttClient(client))

    this.registerMqttClient(onIotClient.getValue())
  }

  private registerMqttClient(mqttClient: AwsIotDevice) {
    const { thingName } = this.info
    let getClientToken: string

    mqttClient.on('close', () => {
      if (this.onlineNamedControlClient === mqttClient) {
        this.onlineNamedControlClient = undefined
      }
      logDebug('MQTT client closed')
    })

    mqttClient.on('offline', () => {
      if (this.onlineNamedControlClient === mqttClient) {
        this.onlineNamedControlClient = undefined
      }
      logDebug('MQTT client offline')
    })

    mqttClient.on(
      'status',
      (
        topic,
        message,
        clientToken,
        status: { state: { desired: T; reported: T } },
      ) => {
        if (topic !== thingName) {
          // status for a different thing
          return
        }

        this.onStatusToken.next(clientToken)

        if (clientToken === getClientToken) {
          const { state } = status

          if (
            this.mqttClient === mqttClient &&
            state.reported &&
            typeof state.reported === 'object'
          ) {
            this.reportedState.next(state.reported)
          }
          this.onCurrentState.next(assignState(state.reported, state.desired))
        }
      },
    )

    mqttClient.on('foreignStateChange', (topic, message, s) => {
      const currentState = this.onCurrentState.getValue()

      if (!currentState || topic !== thingName) {
        return
      }

      if (
        this.mqttClient === mqttClient &&
        s.state?.reported &&
        typeof s.state.reported === 'object'
      ) {
        this.reportedState.next(
          assignState<T>(this.reportedState.getValue() || {}, s.state.reported),
        )
      }
      if (!s.state) return
      this.onCurrentState.next(
        assignState(
          assignState(currentState, s.state.reported),
          s.state.desired,
        ),
      )
    })

    // Attach connect handler synchronously to avoid missing the event.
    // Previously this was deferred behind previousUpdatePromise, causing a
    // race where 'connect' fired before the listener was registered.
    let registered = false
    const connectAndRegisterPromise = new Promise<void>((resolve) => {
        mqttClient.on('connect', () => {
          if (this.mqttClient === mqttClient) {
            this.onlineNamedControlClient = mqttClient
          }
          if (registered) {
            // SDK-internal reconnect on the same client: the thing is already
            // registered (re-registering errors), but the shadow may have
            // changed while we were disconnected - fetch it fresh
            const refetchToken = mqttClient.get(thingName)
            if (refetchToken) {
              getClientToken = refetchToken
              logInfo(
                `[IotDevice] Re-fetching shadow after reconnect for ${this.name} (token: ${refetchToken})`,
              )
            } else {
              logError(
                `[IotDevice] Shadow re-fetch after reconnect returned no token for ${this.name} (operation in progress?)`,
              )
            }
            return
          }
          registered = true

          mqttClient.register(thingName, {}, () => {
            getClientToken = mqttClient.get(thingName)!
            resolve(
              firstValueFrom(
                this.onStatusToken.pipe(
                  filter((token) => token === getClientToken),
                ),
              ) as Promise<any>,
            )
          })
        })
      }),
      // A client that never connects (e.g. created moments before a network
      // outage, then replaced with fresh credentials once the outage ends)
      // would otherwise leave connectAndRegisterPromise pending forever.
      // Because every command is chained through previousUpdatePromise, a
      // single such client would permanently wedge the command queue while
      // state updates continue to flow through the other listeners above.
      // Once a newer client exists, stop waiting on this one.
      supersededPromise = firstValueFrom(
        this.onIotClient.pipe(filter((client) => client !== mqttClient)),
      ),
      // true once this client is fully registered, false if it was replaced
      // first. update() uses this to wait for a client that can actually
      // accept commands - the sdk's update() returns null (dropping the
      // command) if called before registration completes
      registrationOutcome = Promise.race([
        connectAndRegisterPromise.then(() => true),
        supersededPromise.then(() => false),
      ])

    this.latestRegistrationOutcome = registrationOutcome

    this.previousUpdatePromise = this.previousUpdatePromise
      .catch((_) => {
        // ignore errors, they shouldn't be possible
        void _
      })
      .then(() => registrationOutcome)
  }

  getCurrentState() {
    return firstValueFrom(this.onState)
  }

  update(update: DeepPartial<T>) {
    this.previousUpdatePromise = this.previousUpdatePromise
      .catch((_) => {
        // ignore errors, they shouldn't be possible
        void _
      })
      .then(async () => {
        while (!(await this.latestRegistrationOutcome)) {
          // a false outcome means that client was replaced before it
          // finished registering. The replacement installs its own outcome
          // before the false resolved (the constructor's skip(1)
          // subscription runs ahead of supersededPromise's subscriber), so
          // loop to await the replacement's registration rather than
          // dropping the command
        }

        if (!this.mqttClient) {
          logError(`Unable to Update ${this.name} - No MQTT Client Registered`)
          return
        }

        const updateToken = this.mqttClient.update(this.info.thingName, {
          state: {
            desired: update,
          },
        })

        if (!updateToken) {
          logError(
            `Failed to apply update to ${
              this.name
            } because another update was in progress: ${JSON.stringify(update)}`,
          )
        }

        const requestComplete = firstValueFrom(
          this.onStatusToken.pipe(filter((token) => token === updateToken)),
        )

        // wait a max of 30 seconds to finish request
        return Promise.race([requestComplete, delay(30000)])
      })
  }
}
