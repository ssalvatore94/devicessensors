import React, { useMemo, useRef, useState } from 'react'
import {
  Alert,
  AppState,
  PermissionsAndroid,
  Pressable,
  Platform,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'

import { RGBWaveform } from '../components/RGBWaveform'
import { SensorCard } from '../components/SensorCard'

import { useThrottledValue } from '../hooks/useThrottledValue'
import {
  ANDROID_SENSOR_STRING_TYPE,
  androidStartByStringType,
  androidStopByStringType,
  iosStartActivity,
  iosStartAltimeter,
  iosStartPedometer,
  iosStopActivity,
  iosStopAltimeter,
  iosStopPedometer,
  isMobileSensorsAvailable,
  mobileSensorsEmitter,
  deleteAllRecordings,
  deleteRecording,
  getWavWaveform,
  setAudioPlaybackVolume,
  pauseAudioPlayback,
  resumeAudioPlayback,
  seekAudioPlayback,
  startAudioPlayback,
  startAudioRecording,
  startMicrophone,
  startLocationUpdates,
  stopAudioPlayback,
  stopAudioRecording,
  stopMicrophone,
  stopLocationUpdates,
  type IOSActivityPayload,
  type IOSAltimeterPayload,
  type IOSPedometerPayload,
  type MobileSensorsAndroidPayload,
  type MobileSensorsAudioPlaybackPayload,
  type MobileSensorsErrorPayload,
  type MobileSensorsLocationPayload,
  type MobileSensorsMicrophonePayload,
} from '../native/MobileSensors'

type SensorStatus = 'inactive' | 'active' | 'unavailable' | 'error'

function useAndroidNativeStream(opts: {
  key: string
  enabled: boolean
  stringType: string
  samplingPeriodUs: number
  uiThrottleMs: number
  requiresActivityRecognition?: boolean
}) {
  const [live, setLive] = useState<Record<string, unknown> | null>(null)
  const [status, setStatus] = useState<SensorStatus>('inactive')
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const throttledLive = useThrottledValue(live, opts.uiThrottleMs)

  React.useEffect(() => {
    if (Platform.OS !== 'android') return
    if (!opts.enabled) {
      setStatus('inactive')
      setErrorMessage(undefined)
      return
    }

    if (!isMobileSensorsAvailable()) {
      setStatus('unavailable')
      setErrorMessage('Modulo MobileSensors non disponibile')
      return
    }

    let alive = true
    const subs = [
      mobileSensorsEmitter.addListener(
        'mobileSensors:onSensor',
        (p: MobileSensorsAndroidPayload) => {
          if (!alive) return
          if (p.stringType !== opts.stringType) return
          setLive({
            stringType: p.stringType,
            name: p.name,
            values: p.values,
            accuracy: p.accuracy,
            timestampNs: p.timestampNs,
          })
        },
      ),
      mobileSensorsEmitter.addListener('mobileSensors:onError', (p: MobileSensorsErrorPayload) => {
        if (!alive) return
        setStatus('error')
        setErrorMessage(`${p.code}: ${p.message}`)
      }),
    ]

    const start = async () => {
      try {
        setStatus('active')
        setErrorMessage(undefined)

        const apiLevel =
          typeof Platform.Version === 'number'
            ? Platform.Version
            : Number.parseInt(String(Platform.Version), 10)

        if (opts.requiresActivityRecognition && apiLevel >= 29) {
          const res = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION,
          )
          if (res !== PermissionsAndroid.RESULTS.GRANTED) {
            setStatus('error')
            setErrorMessage('Permesso ACTIVITY_RECOGNITION negato')
            return
          }
        }

        await androidStartByStringType(opts.stringType, opts.samplingPeriodUs)
      } catch (e) {
        const anyErr = e as any
        const code = typeof anyErr?.code === 'string' ? anyErr.code : undefined
        const message = e instanceof Error ? e.message : String(e)
        if (code === 'E_SENSOR_UNAVAILABLE' || message.includes('E_SENSOR_UNAVAILABLE')) {
          setStatus('unavailable')
          setErrorMessage('Sensore non disponibile su questo dispositivo')
          return
        }
        if (code === 'E_MODULE_UNAVAILABLE' || message.includes('E_MODULE_UNAVAILABLE')) {
          setStatus('unavailable')
          setErrorMessage('Modulo MobileSensors non disponibile')
          return
        }
        setStatus('error')
        setErrorMessage(message)
      }
    }

    start()

    return () => {
      alive = false
      subs.forEach((s) => s.remove())
      androidStopByStringType(opts.stringType).catch(() => {})
      setStatus('inactive')
    }
  }, [opts.enabled, opts.key, opts.requiresActivityRecognition, opts.samplingPeriodUs, opts.stringType, opts.uiThrottleMs])

  return { live: throttledLive, status, errorMessage }
}

type MicrophoneLive = {
  rms?: number
  db?: number
  normalized: number
  timestampMs?: number
}

type RecordingState = 'idle' | 'recording' | 'saved'
type PlaybackState = 'stopped' | 'playing' | 'paused'

export function formatMmSs(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const mm = Math.floor(total / 60)
  const ss = total % 60
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

export function estimatePlaybackPositionMs(opts: {
  lastPositionMs: number
  lastUpdateWallMs: number
  nowWallMs: number
  durationMs: number
}) {
  const { durationMs, lastPositionMs, lastUpdateWallMs, nowWallMs } = opts
  if (durationMs <= 0) return 0
  const delta = Math.max(0, nowWallMs - lastUpdateWallMs)
  const next = lastPositionMs + delta
  return Math.max(0, Math.min(durationMs, next))
}

export function shouldRestartFromBeginning(opts: {
  playbackState: 'playing' | 'paused' | 'stopped'
  positionMs: number
  durationMs: number
}) {
  const { playbackState, positionMs, durationMs } = opts
  if (playbackState !== 'paused') return false
  if (durationMs <= 0) return false
  return positionMs >= durationMs - 200
}

function clamp01(n: number) {
  if (n <= 0) return 0
  if (n >= 1) return 1
  return n
}

function normalizeMicrophone(p: MobileSensorsMicrophonePayload): number {
  if (typeof p.normalized === 'number' && Number.isFinite(p.normalized)) return clamp01(p.normalized)
  if (typeof p.db === 'number' && Number.isFinite(p.db)) {
    const db = Math.max(-60, Math.min(0, p.db))
    return (db + 60) / 60
  }
  if (typeof p.rms === 'number' && Number.isFinite(p.rms)) return clamp01(p.rms)
  return 0
}

function useMicrophoneStream(opts: { key: string; enabled: boolean; uiThrottleMs: number; startNative?: boolean }) {
  const [live, setLive] = useState<MicrophoneLive | null>(null)
  const [status, setStatus] = useState<SensorStatus>('inactive')
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const throttledLive = useThrottledValue(live, opts.uiThrottleMs)

  React.useEffect(() => {
    if (!opts.enabled) {
      setStatus('inactive')
      setErrorMessage(undefined)
      return
    }

    if (!isMobileSensorsAvailable()) {
      setStatus('unavailable')
      setErrorMessage('Modulo MobileSensors non disponibile')
      return
    }

    let alive = true
    const sub = mobileSensorsEmitter.addListener(
      'mobileSensors:onMicrophoneLevel',
      (p: MobileSensorsMicrophonePayload) => {
        if (!alive) return
        setLive({
          rms: typeof p.rms === 'number' ? Number(p.rms) : undefined,
          db: typeof p.db === 'number' ? Number(p.db) : undefined,
          normalized: normalizeMicrophone(p),
          timestampMs: typeof p.timestampMs === 'number' ? Number(p.timestampMs) : undefined,
        })
      },
    )
    const errSub = mobileSensorsEmitter.addListener('mobileSensors:onError', (p: MobileSensorsErrorPayload) => {
      if (!alive) return
      setStatus(p.code === 'E_PERMISSION' || p.code === 'E_UNAVAILABLE' ? 'unavailable' : 'error')
      setErrorMessage(`${p.code}: ${p.message}`)
    })

    let didStartNative = false
    const start = async () => {
      if (opts.startNative === false) return
      try {
        setStatus('active')
        setErrorMessage(undefined)

        if (Platform.OS === 'android') {
          const res = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          )
          if (res !== PermissionsAndroid.RESULTS.GRANTED) {
            setStatus('error')
            setErrorMessage('Permesso RECORD_AUDIO negato')
            return
          }
        }

        await startMicrophone(16000)
        didStartNative = true
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        if (message.includes('E_MODULE_UNAVAILABLE')) {
          setStatus('unavailable')
          setErrorMessage('Modulo MobileSensors non disponibile')
          return
        }
        setStatus('error')
        setErrorMessage(message)
      }
    }

    start()

    return () => {
      alive = false
      sub.remove()
      errSub.remove()
      if (didStartNative) stopMicrophone().catch(() => {})
      setStatus('inactive')
    }
  }, [opts.enabled, opts.key, opts.startNative, opts.uiThrottleMs])

  return { live: throttledLive, status, errorMessage }
}

function useLocationStream(opts: { key: string; enabled: boolean; uiThrottleMs: number }) {
  const [live, setLive] = useState<Record<string, unknown> | null>(null)
  const [status, setStatus] = useState<SensorStatus>('inactive')
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const throttledLive = useThrottledValue(live, opts.uiThrottleMs)

  React.useEffect(() => {
    if (!opts.enabled) {
      setStatus('inactive')
      setErrorMessage(undefined)
      return
    }

    if (!isMobileSensorsAvailable()) {
      setStatus('unavailable')
      setErrorMessage('Modulo MobileSensors non disponibile')
      return
    }

    let alive = true
    const sub = mobileSensorsEmitter.addListener('mobileSensors:onLocation', (p: MobileSensorsLocationPayload) => {
      if (!alive) return
      setLive({
        provider: p.provider,
        latitude: Number(p.latitude),
        longitude: Number(p.longitude),
        accuracy: p.accuracy == null ? undefined : Number(p.accuracy),
        altitude: p.altitude == null ? undefined : Number(p.altitude),
        speed: p.speed == null ? undefined : Number(p.speed),
        bearing: p.bearing == null ? undefined : Number(p.bearing),
        timestampMs: p.timestampMs == null ? undefined : Number(p.timestampMs),
      })
    })

    const errSub = mobileSensorsEmitter.addListener('mobileSensors:onError', (p: MobileSensorsErrorPayload) => {
      if (!alive) return
      setStatus(p.code === 'E_LOCATION_DISABLED' || p.code === 'E_UNAVAILABLE' ? 'unavailable' : 'error')
      setErrorMessage(`${p.code}: ${p.message}`)
    })

    const start = async () => {
      try {
        setStatus('active')
        setErrorMessage(undefined)

        if (Platform.OS === 'android') {
          const res = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          )
          if (res !== PermissionsAndroid.RESULTS.GRANTED) {
            setStatus('error')
            setErrorMessage('Permesso ACCESS_FINE_LOCATION negato')
            return
          }
        }

        await startLocationUpdates(1000, 0)
      } catch (e) {
        const anyErr = e as any
        const code = typeof anyErr?.code === 'string' ? anyErr.code : undefined
        const message = e instanceof Error ? e.message : String(e)
        if (code === 'E_LOCATION_DISABLED' || message.includes('E_LOCATION_DISABLED')) {
          setStatus('unavailable')
          setErrorMessage('Location disabilitata')
          return
        }
        if (code === 'E_PERMISSION' || message.includes('E_PERMISSION')) {
          setStatus('error')
          setErrorMessage('Permesso location mancante')
          return
        }
        if (code === 'E_MODULE_UNAVAILABLE' || message.includes('E_MODULE_UNAVAILABLE')) {
          setStatus('unavailable')
          setErrorMessage('Modulo MobileSensors non disponibile')
          return
        }
        setStatus('error')
        setErrorMessage(message)
      }
    }

    start()

    return () => {
      alive = false
      sub.remove()
      errSub.remove()
      stopLocationUpdates().catch(() => {})
      setStatus('inactive')
    }
  }, [opts.enabled, opts.key, opts.uiThrottleMs])

  return { live: throttledLive, status, errorMessage }
}

function useIOSStream<T extends Record<string, unknown>>(opts: {
  key: string
  enabled: boolean
  eventName: string
  start: () => Promise<void>
  stop: () => Promise<void>
  uiThrottleMs: number
  mapPayload: (p: any) => T
}) {
  const { enabled, eventName, key, mapPayload, start, stop, uiThrottleMs } = opts
  const [live, setLive] = useState<T | null>(null)
  const [status, setStatus] = useState<SensorStatus>('inactive')
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const throttledLive = useThrottledValue(live, uiThrottleMs)

  React.useEffect(() => {
    if (Platform.OS !== 'ios') return
    if (!enabled) {
      setStatus('inactive')
      setErrorMessage(undefined)
      return
    }

    if (!isMobileSensorsAvailable()) {
      setStatus('unavailable')
      setErrorMessage('Modulo MobileSensors non disponibile')
      return
    }

    let alive = true
    setStatus('active')
    setErrorMessage(undefined)

    const sub = mobileSensorsEmitter.addListener(eventName, (p: any) => {
      if (!alive) return
      setLive(mapPayload(p))
    })
    const errSub = mobileSensorsEmitter.addListener('mobileSensors:onError', (p: MobileSensorsErrorPayload) => {
      if (!alive) return
      setStatus('error')
      setErrorMessage(`${p.code}: ${p.message}`)
    })

    start()
      .catch((e) => {
        if (!alive) return
        setStatus('error')
        setErrorMessage(e instanceof Error ? e.message : String(e))
      })

    return () => {
      alive = false
      sub.remove()
      errSub.remove()
      stop().catch(() => {})
      setStatus('inactive')
    }
  }, [enabled, eventName, key, mapPayload, start, stop])

  return { live: throttledLive, status, errorMessage }
}

export function PlatformSensorsScreen() {
  const isAndroid = Platform.OS === 'android'
  const [enabled, setEnabled] = useState<Record<string, boolean>>({
    location: false,
    light: false,
    proximity: false,
    stepCounter: false,
    typeAccelerometer: false,
    typeAmbientTemperature: false,
    typeGravity: false,
    typeGyroscope: false,
    typeLinearAcceleration: false,
    typeMagneticField: false,
    typeOrientation: false,
    typePressure: false,
    typeRelativeHumidity: false,
    typeRotationVector: false,
    typeTemperature: false,
    microphone: false,
    camera: false,
    bleScan: false,
    nfcTag: false,
    pedometer: false,
    altimeter: false,
    activity: false,
  })

  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [recordingFilePath, setRecordingFilePath] = useState<string | null>(null)
  const [recordingDurationMs, setRecordingDurationMs] = useState<number>(0)
  const [recordingElapsedMs, setRecordingElapsedMs] = useState<number>(0)
  const recordingStartMsRef = useRef<number | null>(null)

  const [waveform, setWaveform] = useState<number[]>([])
  const [timelineWidth, setTimelineWidth] = useState<number>(0)

  const [playbackState, setPlaybackState] = useState<PlaybackState>('stopped')
  const [playbackPositionMs, setPlaybackPositionMs] = useState<number>(0)
  const [playbackDurationMs, setPlaybackDurationMs] = useState<number>(0)
  const [playbackVolume01, setPlaybackVolume01] = useState<number>(1)

  const playbackStateRef = useRef<PlaybackState>('stopped')
  const playbackClockRef = useRef<{ lastPositionMs: number; lastUpdateWallMs: number }>({
    lastPositionMs: 0,
    lastUpdateWallMs: Date.now(),
  })
  const isDraggingTimelineRef = useRef<boolean>(false)

  React.useEffect(() => {
    playbackStateRef.current = playbackState
  }, [playbackState])

  const resetAudioUi = React.useCallback(() => {
    recordingStartMsRef.current = null
    setRecordingState('idle')
    setRecordingFilePath(null)
    setRecordingDurationMs(0)
    setRecordingElapsedMs(0)
    setWaveform([])
    setPlaybackState('stopped')
    setPlaybackPositionMs(0)
    setPlaybackDurationMs(0)
    playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
    isDraggingTimelineRef.current = false
  }, [])

  React.useEffect(() => {
    const sub = mobileSensorsEmitter.addListener(
      'mobileSensors:onAudioPlayback',
      (p: MobileSensorsAudioPlaybackPayload) => {
        const pos = Number(p.positionMs) || 0
        const dur = Number(p.durationMs) || 0

        if (playbackStateRef.current === 'stopped' && p.state !== 'playing') {
          return
        }

        playbackClockRef.current = { lastPositionMs: pos, lastUpdateWallMs: Date.now() }

        if (dur > 0 && pos >= dur - 20 && p.state !== 'playing') {
          stopAudioPlayback().catch(() => {})
          setPlaybackDurationMs(dur)
          setPlaybackPositionMs(0)
          setPlaybackState('stopped')
          playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
          return
        }

        setPlaybackPositionMs(pos)
        setPlaybackDurationMs(dur)
        setPlaybackState(p.state === 'playing' ? 'playing' : 'paused')
      },
    )
    return () => sub.remove()
  }, [])

  React.useEffect(() => {
    const sub = mobileSensorsEmitter.addListener('mobileSensors:onAudioPlaybackEnded', (p: any) => {
      const dur = Number(p?.durationMs) || 0
      stopAudioPlayback().catch(() => {})
      setPlaybackDurationMs(dur)
      setPlaybackPositionMs(0)
      setPlaybackState('stopped')
      playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
    })
    return () => sub.remove()
  }, [])

  React.useEffect(() => {
    if (playbackState !== 'playing') return
    const id = setInterval(() => {
      if (isDraggingTimelineRef.current) return
      const dur = playbackDurationMs
      const now = Date.now()
      const next = estimatePlaybackPositionMs({
        lastPositionMs: playbackClockRef.current.lastPositionMs,
        lastUpdateWallMs: playbackClockRef.current.lastUpdateWallMs,
        nowWallMs: now,
        durationMs: dur,
      })

      playbackClockRef.current = { lastPositionMs: next, lastUpdateWallMs: now }
      setPlaybackPositionMs(next)

      if (dur > 0 && next >= dur) {
        stopAudioPlayback().catch(() => {})
        setPlaybackPositionMs(0)
        setPlaybackState('stopped')
        playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
      }
    }, 1000)
    return () => clearInterval(id)
  }, [playbackDurationMs, playbackState])

  React.useEffect(() => {
    if (recordingState !== 'saved') return
    setAudioPlaybackVolume(playbackVolume01).catch(() => {})
  }, [playbackVolume01, recordingState])

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'inactive' || state === 'background') {
        stopAudioPlayback().catch(() => {})
        stopAudioRecording().catch(() => {})
        deleteAllRecordings().catch(() => {})
        resetAudioUi()
      }
    })
    return () => {
      sub.remove()
      stopAudioPlayback().catch(() => {})
      stopAudioRecording().catch(() => {})
      deleteAllRecordings().catch(() => {})
    }
  }, [resetAudioUi])

  React.useEffect(() => {
    if (recordingState !== 'recording') return
    const id = setInterval(() => {
      const start = recordingStartMsRef.current
      if (!start) return
      setRecordingElapsedMs(Date.now() - start)
    }, 250)
    return () => clearInterval(id)
  }, [recordingState])

  React.useEffect(() => {
    if (recordingState !== 'saved') return
    if (!recordingFilePath) return
    if (timelineWidth <= 0) return

    const bars = Math.max(1, Math.floor(timelineWidth / 0.5))
    getWavWaveform(recordingFilePath, bars)
      .then((w) => setWaveform(Array.isArray(w) ? w : []))
      .catch(() => setWaveform([]))
  }, [recordingFilePath, recordingState, timelineWidth])

  const location = useLocationStream({
    key: 'location',
    enabled: enabled.location,
    uiThrottleMs: 800,
  })

  const microphone = useMicrophoneStream({
    key: 'microphone',
    enabled: enabled.microphone,
    startNative: recordingState === 'idle',
    uiThrottleMs: 50,
  })

  const androidLight = useAndroidNativeStream({
    key: 'android:light',
    enabled: isAndroid && enabled.light,
    stringType: ANDROID_SENSOR_STRING_TYPE.LIGHT,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidProximity = useAndroidNativeStream({
    key: 'android:proximity',
    enabled: isAndroid && enabled.proximity,
    stringType: ANDROID_SENSOR_STRING_TYPE.PROXIMITY,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidStepCounter = useAndroidNativeStream({
    key: 'android:step_counter',
    enabled: isAndroid && enabled.stepCounter,
    stringType: ANDROID_SENSOR_STRING_TYPE.STEP_COUNTER,
    samplingPeriodUs: 500_000,
    uiThrottleMs: 500,
    requiresActivityRecognition: true,
  })

  const androidTypeAccelerometer = useAndroidNativeStream({
    key: 'android:type_accelerometer',
    enabled: isAndroid && enabled.typeAccelerometer,
    stringType: ANDROID_SENSOR_STRING_TYPE.ACCELEROMETER,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeAmbientTemperature = useAndroidNativeStream({
    key: 'android:type_ambient_temperature',
    enabled: isAndroid && enabled.typeAmbientTemperature,
    stringType: ANDROID_SENSOR_STRING_TYPE.AMBIENT_TEMPERATURE,
    samplingPeriodUs: 1_000_000,
    uiThrottleMs: 1000,
  })

  const androidTypeGravity = useAndroidNativeStream({
    key: 'android:type_gravity',
    enabled: isAndroid && enabled.typeGravity,
    stringType: ANDROID_SENSOR_STRING_TYPE.GRAVITY,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeGyroscope = useAndroidNativeStream({
    key: 'android:type_gyroscope',
    enabled: isAndroid && enabled.typeGyroscope,
    stringType: ANDROID_SENSOR_STRING_TYPE.GYROSCOPE,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeLinearAcceleration = useAndroidNativeStream({
    key: 'android:type_linear_acceleration',
    enabled: isAndroid && enabled.typeLinearAcceleration,
    stringType: ANDROID_SENSOR_STRING_TYPE.LINEAR_ACCELERATION,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeMagneticField = useAndroidNativeStream({
    key: 'android:type_magnetic_field',
    enabled: isAndroid && enabled.typeMagneticField,
    stringType: ANDROID_SENSOR_STRING_TYPE.MAGNETIC_FIELD,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeOrientation = useAndroidNativeStream({
    key: 'android:type_orientation',
    enabled: isAndroid && enabled.typeOrientation,
    stringType: ANDROID_SENSOR_STRING_TYPE.ORIENTATION,
    samplingPeriodUs: 200_000,
    uiThrottleMs: 400,
  })

  const androidTypePressure = useAndroidNativeStream({
    key: 'android:type_pressure',
    enabled: isAndroid && enabled.typePressure,
    stringType: ANDROID_SENSOR_STRING_TYPE.PRESSURE,
    samplingPeriodUs: 200_000,
    uiThrottleMs: 400,
  })

  const androidTypeRelativeHumidity = useAndroidNativeStream({
    key: 'android:type_relative_humidity',
    enabled: isAndroid && enabled.typeRelativeHumidity,
    stringType: ANDROID_SENSOR_STRING_TYPE.RELATIVE_HUMIDITY,
    samplingPeriodUs: 1_000_000,
    uiThrottleMs: 1000,
  })

  const androidTypeRotationVector = useAndroidNativeStream({
    key: 'android:type_rotation_vector',
    enabled: isAndroid && enabled.typeRotationVector,
    stringType: ANDROID_SENSOR_STRING_TYPE.ROTATION_VECTOR,
    samplingPeriodUs: 100_000,
    uiThrottleMs: 250,
  })

  const androidTypeTemperature = useAndroidNativeStream({
    key: 'android:type_temperature',
    enabled: isAndroid && enabled.typeTemperature,
    stringType: ANDROID_SENSOR_STRING_TYPE.TEMPERATURE,
    samplingPeriodUs: 1_000_000,
    uiThrottleMs: 1000,
  })

  const iosPedometer = useIOSStream<Record<string, unknown>>({
    key: 'ios:pedometer',
    enabled: !isAndroid && enabled.pedometer,
    eventName: 'mobileSensors:onPedometer',
    start: iosStartPedometer,
    stop: iosStopPedometer,
    uiThrottleMs: 500,
    mapPayload: (p: IOSPedometerPayload) => ({
      steps: Number(p.steps),
      distance: Number(p.distance),
      floorsAscended: Number(p.floorsAscended),
      floorsDescended: Number(p.floorsDescended),
    }),
  })

  const iosAltimeter = useIOSStream<Record<string, unknown>>({
    key: 'ios:altimeter',
    enabled: !isAndroid && enabled.altimeter,
    eventName: 'mobileSensors:onAltimeter',
    start: iosStartAltimeter,
    stop: iosStopAltimeter,
    uiThrottleMs: 500,
    mapPayload: (p: IOSAltimeterPayload) => ({
      relativeAltitude: Number(p.relativeAltitude),
      pressure: Number(p.pressure),
    }),
  })

  const iosActivity = useIOSStream<Record<string, unknown>>({
    key: 'ios:activity',
    enabled: !isAndroid && enabled.activity,
    eventName: 'mobileSensors:onActivity',
    start: iosStartActivity,
    stop: iosStopActivity,
    uiThrottleMs: 1000,
    mapPayload: (p: IOSActivityPayload) => ({
      stationary: !!p.stationary,
      walking: !!p.walking,
      running: !!p.running,
      automotive: !!p.automotive,
      cycling: !!p.cycling,
      unknown: !!p.unknown,
      confidence: Number(p.confidence),
    }),
  })

  const audioDurationMs = playbackDurationMs || recordingDurationMs
  const progress01 = audioDurationMs > 0 ? clamp01(playbackPositionMs / audioDurationMs) : 0
  const cursorLeft = timelineWidth > 0 ? progress01 * timelineWidth : 0

  const timelinePanResponder = useMemo(() => {
    const canDrag = recordingState === 'saved' && timelineWidth > 0 && audioDurationMs > 0
    const toPosition = (x: number) => {
      const clamped = clamp01(x / timelineWidth)
      return clamped * audioDurationMs
    }

    return PanResponder.create({
      onStartShouldSetPanResponder: () => canDrag,
      onMoveShouldSetPanResponder: () => canDrag,
      onPanResponderGrant: (evt) => {
        if (!canDrag) return
        isDraggingTimelineRef.current = true
        setPlaybackPositionMs(toPosition(evt.nativeEvent.locationX))
      },
      onPanResponderMove: (evt) => {
        if (!canDrag) return
        setPlaybackPositionMs(toPosition(evt.nativeEvent.locationX))
      },
      onPanResponderRelease: (evt) => {
        if (!canDrag) return
        isDraggingTimelineRef.current = false
        const pos = toPosition(evt.nativeEvent.locationX)
        setPlaybackPositionMs(pos)
        playbackClockRef.current = { lastPositionMs: pos, lastUpdateWallMs: Date.now() }
        seekAudioPlayback(Math.round(pos)).catch(() => {})
      },
    })
  }, [audioDurationMs, recordingState, timelineWidth])

  const onPressRecord = React.useCallback(async () => {
    if (recordingState === 'saved') {
      Alert.alert(
        'Registrazione già presente',
        'Elimina o riproduci la registrazione corrente prima di registrare di nuovo.',
      )
      return
    }

    if (recordingState === 'recording') {
      try {
        const res = await stopAudioRecording()
        setRecordingState('saved')
        setRecordingDurationMs(Number(res.durationMs) || 0)
        setRecordingFilePath(res.filePath)
        setEnabled((prev) => ({ ...prev, microphone: false }))
      } catch (e) {
        Alert.alert('Errore', e instanceof Error ? e.message : String(e))
      }
      return
    }

    try {
      if (Platform.OS === 'android') {
        const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)
        if (res !== PermissionsAndroid.RESULTS.GRANTED) {
          Alert.alert('Errore', 'Permesso RECORD_AUDIO negato')
          return
        }
      }

      stopAudioPlayback().catch(() => {})
      setPlaybackState('stopped')
      setPlaybackPositionMs(0)
      setPlaybackDurationMs(0)
      setWaveform([])
      setRecordingDurationMs(0)
      setRecordingElapsedMs(0)
      setRecordingFilePath(null)

      recordingStartMsRef.current = Date.now()
      setRecordingElapsedMs(0)
      setRecordingState('recording')
      setEnabled((prev) => ({ ...prev, microphone: true }))

      const started = await startAudioRecording({ sampleRateHz: 16000 })
      setRecordingFilePath(started.filePath)
    } catch (e) {
      Alert.alert('Errore', e instanceof Error ? e.message : String(e))
      recordingStartMsRef.current = null
      setRecordingState('idle')
      setEnabled((prev) => ({ ...prev, microphone: false }))
    }
  }, [recordingState])

  const onPressPlayPause = React.useCallback(async () => {
    if (!recordingFilePath || recordingState !== 'saved') return
    try {
      if (playbackState === 'playing') {
        playbackClockRef.current = { lastPositionMs: playbackPositionMs, lastUpdateWallMs: Date.now() }
        await pauseAudioPlayback()
        setPlaybackState('paused')
        return
      }

      if (playbackState === 'paused') {
        if (
          shouldRestartFromBeginning({
            playbackState,
            positionMs: playbackPositionMs,
            durationMs: playbackDurationMs,
          })
        ) {
          await stopAudioPlayback().catch(() => {})
          setPlaybackState('stopped')
          setPlaybackPositionMs(0)
          playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }

          setAudioPlaybackVolume(playbackVolume01).catch(() => {})
          const res = await startAudioPlayback(recordingFilePath)
          setPlaybackDurationMs(Number(res.durationMs) || 0)
          setPlaybackPositionMs(0)
          setPlaybackState('playing')
          playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
          return
        }

        playbackClockRef.current = { lastPositionMs: playbackPositionMs, lastUpdateWallMs: Date.now() }
        setAudioPlaybackVolume(playbackVolume01).catch(() => {})
        await resumeAudioPlayback()
        setPlaybackState('playing')
        return
      }

      playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
      setAudioPlaybackVolume(playbackVolume01).catch(() => {})
      const res = await startAudioPlayback(recordingFilePath)
      setPlaybackDurationMs(Number(res.durationMs) || 0)
      setPlaybackPositionMs(0)
      setPlaybackState('playing')
    } catch (e) {
      Alert.alert('Errore', e instanceof Error ? e.message : String(e))
    }
  }, [playbackDurationMs, playbackPositionMs, playbackState, playbackVolume01, recordingFilePath, recordingState])

  const onPressStopPlayback = React.useCallback(async () => {
    try {
      await stopAudioPlayback()
    } catch {
    }
    setPlaybackState('stopped')
    setPlaybackPositionMs(0)
    playbackClockRef.current = { lastPositionMs: 0, lastUpdateWallMs: Date.now() }
    isDraggingTimelineRef.current = false
  }, [])

  const onPressTrash = React.useCallback(() => {
    if (!recordingFilePath || recordingState === 'idle') return
    Alert.alert(
      'Elimina registrazione',
      'Vuoi cancellare definitivamente la registrazione corrente?',
      [
        { text: 'Annulla', style: 'cancel' },
        {
          text: 'Elimina',
          style: 'destructive',
          onPress: () => {
            stopAudioPlayback().catch(() => {})
            stopAudioRecording().catch(() => {})
            deleteRecording(recordingFilePath).catch(() => {})
            resetAudioUi()
          },
        },
      ],
    )
  }, [recordingFilePath, recordingState, resetAudioUi])

  const microphoneLiveTop = (
    <View style={styles.micPanel}>
      <View style={styles.micPanelTopRow}>
        <Pressable
          accessibilityRole="button"
          onPress={onPressRecord}
          style={[
            styles.recordButton,
            recordingState === 'recording' ? styles.recordButtonOn : styles.recordButtonOff,
          ]}
        >
          <View style={[styles.micIcon, recordingState === 'recording' ? styles.micIconOn : null]} />
          <Text style={[styles.recordButtonText, recordingState === 'recording' ? styles.recordButtonTextOn : null]}>
            {recordingState === 'recording' ? 'Stop' : 'Registra'}
          </Text>
        </Pressable>

        <View style={styles.micTimerBox}>
          <Text style={styles.micTimerText}>
            {recordingState === 'recording'
              ? formatMmSs(recordingElapsedMs)
              : recordingState === 'saved'
                ? formatMmSs(recordingDurationMs)
                : '00:00'}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={onPressTrash}
          style={styles.trashButton}
        >
          <Text style={styles.trashText}>Cestino</Text>
        </Pressable>
      </View>

      <RGBWaveform
        active={enabled.microphone}
        level={
          microphone.live && typeof (microphone.live as any).normalized === 'number'
            ? (microphone.live as any).normalized
            : 0
        }
      />

      {recordingState === 'saved' ? (
        <View style={styles.playerBox}>
          <View
            style={styles.timeline}
            onLayout={(e) => setTimelineWidth(e.nativeEvent.layout.width)}
            {...timelinePanResponder.panHandlers}
          >
            <View style={styles.waveformRow}>
              {waveform.map((v, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.waveBar,
                    { height: Math.max(2, Math.min(64, v * 64)) },
                  ]}
                />
              ))}
            </View>
            <View style={[styles.cursor, { left: cursorLeft }]} />
          </View>

          <View style={styles.playerControls}>
            <Pressable accessibilityRole="button" onPress={onPressPlayPause} style={styles.playerButton}>
              <Text style={styles.playerButtonText}>
                {playbackState === 'playing' ? 'Pausa' : 'Play'}
              </Text>
            </Pressable>

            <Pressable accessibilityRole="button" onPress={onPressStopPlayback} style={styles.playerButton}>
              <Text style={styles.playerButtonText}>Stop</Text>
            </Pressable>

            <View style={styles.volumeBox}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setPlaybackVolume01((v) => Math.max(0, Math.round((v - 0.1) * 10) / 10))}
                style={styles.volumeButton}
              >
                <Text style={styles.volumeButtonText}>Vol -</Text>
              </Pressable>
              <Text style={styles.volumeText}>{Math.round(playbackVolume01 * 100)}%</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => setPlaybackVolume01((v) => Math.min(1, Math.round((v + 0.1) * 10) / 10))}
                style={styles.volumeButton}
              >
                <Text style={styles.volumeButtonText}>Vol +</Text>
              </Pressable>
            </View>

            <View style={styles.durationBox}>
              <Text style={styles.durationText}>{formatMmSs(playbackPositionMs)}</Text>
              <Text style={styles.durationText}> / </Text>
              <Text style={styles.durationText}>{formatMmSs(audioDurationMs)}</Text>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  )

  const cards = useMemo(() => {
    const notImplemented = {
      status: 'unavailable' as const,
      errorMessage: 'Non implementato in questa app',
      live: null as Record<string, unknown> | null,
    }

    if (isAndroid) {
      return [
        {
          key: 'location',
          title: 'GPS / Geolocalizzazione',
          subtitle: 'LocationManager',
          data: location,
        },
        {
          key: 'light',
          title: 'Luminosità ambientale (lux)',
          subtitle: `TYPE_LIGHT — ${ANDROID_SENSOR_STRING_TYPE.LIGHT}`,
          data: androidLight,
        },
        {
          key: 'proximity',
          title: 'Prossimità (near/far)',
          subtitle: `TYPE_PROXIMITY — ${ANDROID_SENSOR_STRING_TYPE.PROXIMITY}`,
          data: androidProximity,
        },
        {
          key: 'stepCounter',
          title: 'Step Counter',
          subtitle: `TYPE_STEP_COUNTER — ${ANDROID_SENSOR_STRING_TYPE.STEP_COUNTER}`,
          data: androidStepCounter,
        },
        {
          key: 'typeAccelerometer',
          title: 'TYPE_ACCELEROMETER',
          subtitle: ANDROID_SENSOR_STRING_TYPE.ACCELEROMETER,
          data: androidTypeAccelerometer,
        },
        {
          key: 'typeGyroscope',
          title: 'TYPE_GYROSCOPE',
          subtitle: ANDROID_SENSOR_STRING_TYPE.GYROSCOPE,
          data: androidTypeGyroscope,
        },
        {
          key: 'typeMagneticField',
          title: 'TYPE_MAGNETIC_FIELD (bussola)',
          subtitle: ANDROID_SENSOR_STRING_TYPE.MAGNETIC_FIELD,
          data: androidTypeMagneticField,
        },
        {
          key: 'typePressure',
          title: 'TYPE_PRESSURE (barometro)',
          subtitle: ANDROID_SENSOR_STRING_TYPE.PRESSURE,
          data: androidTypePressure,
        },
        {
          key: 'typeGravity',
          title: 'TYPE_GRAVITY',
          subtitle: ANDROID_SENSOR_STRING_TYPE.GRAVITY,
          data: androidTypeGravity,
        },
        {
          key: 'typeLinearAcceleration',
          title: 'TYPE_LINEAR_ACCELERATION',
          subtitle: ANDROID_SENSOR_STRING_TYPE.LINEAR_ACCELERATION,
          data: androidTypeLinearAcceleration,
        },
        {
          key: 'typeRotationVector',
          title: 'TYPE_ROTATION_VECTOR',
          subtitle: ANDROID_SENSOR_STRING_TYPE.ROTATION_VECTOR,
          data: androidTypeRotationVector,
        },
        {
          key: 'typeAmbientTemperature',
          title: 'TYPE_AMBIENT_TEMPERATURE',
          subtitle: ANDROID_SENSOR_STRING_TYPE.AMBIENT_TEMPERATURE,
          data: androidTypeAmbientTemperature,
        },
        {
          key: 'typeRelativeHumidity',
          title: 'TYPE_RELATIVE_HUMIDITY',
          subtitle: ANDROID_SENSOR_STRING_TYPE.RELATIVE_HUMIDITY,
          data: androidTypeRelativeHumidity,
        },
        {
          key: 'typeTemperature',
          title: 'TYPE_TEMPERATURE',
          subtitle: ANDROID_SENSOR_STRING_TYPE.TEMPERATURE,
          data: androidTypeTemperature,
        },
        {
          key: 'typeOrientation',
          title: 'TYPE_ORIENTATION',
          subtitle: ANDROID_SENSOR_STRING_TYPE.ORIENTATION,
          data: androidTypeOrientation,
        },
        {
          key: 'microphone',
          title: 'Microfono',
          subtitle: 'RECORD_AUDIO',
          data: microphone,
        },
        {
          key: 'camera',
          title: 'Camera',
          subtitle: 'CAMERA',
          data: notImplemented,
        },
        {
          key: 'bleScan',
          title: 'Bluetooth BLE Scan',
          subtitle: 'BLUETOOTH_SCAN',
          data: notImplemented,
        },
        {
          key: 'nfcTag',
          title: 'NFC Tag',
          subtitle: 'NFC',
          data: notImplemented,
        },
      ]
    }

    return [
      {
        key: 'location',
        title: 'GPS / Geolocalizzazione',
        subtitle: 'CoreLocation',
        data: location,
      },
      {
        key: 'pedometer',
        title: 'Pedometro',
        subtitle: 'Core Motion',
        data: iosPedometer,
      },
      {
        key: 'altimeter',
        title: 'Altimetro (relative altitude)',
        subtitle: 'Core Motion',
        data: iosAltimeter,
      },
      {
        key: 'activity',
        title: 'Motion Activity',
        subtitle: 'Core Motion',
        data: iosActivity,
      },
      {
        key: 'microphone',
        title: 'Microfono',
        subtitle: 'AVAudioSession',
        data: microphone,
      },
      {
        key: 'camera',
        title: 'Camera',
        subtitle: 'AVFoundation',
        data: notImplemented,
      },
      {
        key: 'bleScan',
        title: 'Bluetooth BLE Scan',
        subtitle: 'CoreBluetooth',
        data: notImplemented,
      },
      {
        key: 'nfcTag',
        title: 'NFC Tag',
        subtitle: 'CoreNFC',
        data: notImplemented,
      },
    ]
  }, [
    androidLight,
    androidProximity,
    androidStepCounter,
    androidTypeAccelerometer,
    androidTypeAmbientTemperature,
    androidTypeGravity,
    androidTypeGyroscope,
    androidTypeLinearAcceleration,
    androidTypeMagneticField,
    androidTypeOrientation,
    androidTypePressure,
    androidTypeRelativeHumidity,
    androidTypeRotationVector,
    androidTypeTemperature,
    iosActivity,
    iosAltimeter,
    iosPedometer,
    isAndroid,
    location,
    microphone,
  ])

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <Text style={styles.h1}>{isAndroid ? 'Android' : 'iOS'}</Text>
        <Text style={styles.p}>
          Sensori specifici piattaforma (runtime platform detection + permessi quando richiesti).
        </Text>
      </View>

      <View style={styles.list}>
        {cards.map((c) => (
          <SensorCard
            key={c.key}
            title={c.title}
            subtitle={c.subtitle}
            enabled={enabled[c.key]}
            status={c.data.status}
            errorMessage={c.data.errorMessage}
            liveTopContent={
              c.key === 'microphone' ? microphoneLiveTop : undefined
            }
            liveValue={c.data.live}
            onToggle={() =>
              c.key === 'microphone' && recordingState === 'recording'
                ? Alert.alert('Registrazione in corso', 'Interrompi la registrazione prima di disattivare il microfono.')
                : setEnabled((prev) => ({
                    ...prev,
                    [c.key]: !prev[c.key],
                  }))
            }
          />
        ))}
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    gap: 14,
    backgroundColor: '#f7f7f7',
  },
  header: {
    gap: 6,
  },
  h1: {
    fontSize: 28,
    fontWeight: '800',
    color: '#111',
  },
  p: {
    color: '#555',
  },
  list: {
    gap: 12,
  },
  micPanel: {
    gap: 10,
  },
  micPanelTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  recordButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  recordButtonOn: {
    backgroundColor: '#111',
  },
  recordButtonOff: {
    backgroundColor: '#efefef',
  },
  recordButtonText: {
    fontWeight: '800',
    color: '#111',
  },
  recordButtonTextOn: {
    color: '#fff',
  },
  micIcon: {
    width: 12,
    height: 18,
    borderWidth: 2,
    borderColor: '#111',
    borderRadius: 8,
  },
  micIconOn: {
    borderColor: '#fff',
  },
  micTimerBox: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e6e6e6',
  },
  micTimerText: {
    fontFamily: 'Menlo',
    fontWeight: '800',
    color: '#111',
  },
  trashButton: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e6e6e6',
  },
  trashText: {
    fontWeight: '800',
    color: '#b00020',
  },
  playerBox: {
    gap: 10,
  },
  timeline: {
    height: 72,
    borderRadius: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e6e6e6',
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  waveformRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 72,
  },
  waveBar: {
    width: 0.5,
    backgroundColor: '#000',
  },
  cursor: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: '#000',
  },
  playerControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  playerButton: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#efefef',
  },
  playerButtonText: {
    fontWeight: '800',
    color: '#111',
  },
  durationBox: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  durationText: {
    fontFamily: 'Menlo',
    fontWeight: '800',
    color: '#111',
  },
  volumeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  volumeButton: {
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#efefef',
  },
  volumeButtonText: {
    fontWeight: '800',
    color: '#111',
  },
  volumeText: {
    fontFamily: 'Menlo',
    fontWeight: '800',
    color: '#111',
    minWidth: 44,
    textAlign: 'center',
  },
})
