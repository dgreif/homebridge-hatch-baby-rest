import {
  RestMiniAudioTrack,
  restMiniAudioTracks,
  RestMiniState,
} from '../shared/hatch-sleep-types.ts'
import { distinctUntilChanged, map } from 'rxjs/operators'
import {
  convertFromPercentage,
  convertToPercentage,
  IotDevice,
} from './iot-device.ts'
import { SoundMachine } from '../shared/sound-machine.ts'

export class RestMini extends IotDevice<RestMiniState> implements SoundMachine {
  readonly model = 'Rest Mini'
  audioTracks = restMiniAudioTracks

  onVolume = this.onState.pipe(
    map((state) => convertToPercentage(state.current.sound.v)),
    distinctUntilChanged(),
  )

  onAudioPlaying = this.onState.pipe(
    map((state) => state.current.playing !== 'none'),
    distinctUntilChanged(),
  )

  onAudioTrack = this.onState.pipe(
    map((state) => state.current.sound.id),
    distinctUntilChanged(),
  )

  onFirmwareVersion = this.onState.pipe(map((state) => state.deviceInfo.f))

  tryNamedVolume(percentage: number) {
    return this.tryNamedUpdate({
      current: { sound: { v: convertFromPercentage(percentage) } },
    })
  }

  tryNamedAudioPlaying(playing: boolean) {
    return this.tryNamedUpdate({
      current: { playing: playing ? 'remote' : 'none', step: playing ? 1 : 0 },
    })
  }

  tryNamedAudioTrack(id: RestMiniAudioTrack) {
    if (id === RestMiniAudioTrack.None) return this.tryNamedAudioPlaying(false)
    return this.tryNamedUpdate({
      current: {
        playing: 'remote',
        step: 1,
        sound: { id, until: 'indefinite' },
      },
    })
  }

  setVolume(percentage: number) {
    this.update({
      current: {
        sound: {
          v: convertFromPercentage(percentage),
        },
      },
    })
  }

  setAudioPlaying(playing: boolean) {
    if (playing) {
      this.update({
        current: {
          playing: 'remote',
          step: 1,
        },
      })
    } else {
      this.update({
        current: {
          playing: 'none',
          step: 0,
        },
      })
    }
  }

  setAudioTrack(audioTrack: number) {
    if (audioTrack === RestMiniAudioTrack.None) {
      return
    }

    this.update({
      current: {
        playing: 'remote',
        step: 1,
        sound: {
          id: audioTrack as RestMiniAudioTrack,
          until: 'indefinite',
        },
      },
    })
  }
}
