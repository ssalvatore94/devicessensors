import React, { useMemo, useState } from 'react'
import {
  PermissionsAndroid,
  Platform,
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
  startMicrophone,
  startLocationUpdates,
  stopMicrophone,
  stopLocationUpdates,
  type IOSActivityPayload,
  type IOSAltimeterPayload,
  type IOSPedometerPayload,
  type MobileSensorsAndroidPayload,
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

function useMicrophoneStream(opts: { key: string; enabled: boolean; uiThrottleMs: number }) {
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

    const start = async () => {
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
      stopMicrophone().catch(() => {})
      setStatus('inactive')
    }
  }, [opts.enabled, opts.key, opts.uiThrottleMs])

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

  const location = useLocationStream({
    key: 'location',
    enabled: enabled.location,
    uiThrottleMs: 800,
  })

  const microphone = useMicrophoneStream({
    key: 'microphone',
    enabled: enabled.microphone,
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
              c.key === 'microphone' ? (
                <RGBWaveform
                  active={enabled[c.key]}
                  level={
                    c.data.live && typeof (c.data.live as any).normalized === 'number'
                      ? (c.data.live as any).normalized
                      : 0
                  }
                />
              ) : undefined
            }
            liveValue={c.data.live}
            onToggle={() =>
              setEnabled((prev) => ({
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
})
