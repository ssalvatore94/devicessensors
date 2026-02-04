import React, { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import {
  accelerometer,
  barometer,
  gravity,
  gyroscope,
  magnetometer,
  orientation,
  SensorTypes,
  setUpdateIntervalForType,
} from 'react-native-sensors'
import type { BarometerData, OrientationData, SensorData } from 'react-native-sensors'

import { SensorCard } from '../components/SensorCard'

import { useThrottledValue } from '../hooks/useThrottledValue'

type LegacyKey =
  | 'accelerometer'
  | 'gyroscope'
  | 'magnetometer'
  | 'barometer'
  | 'gravity'
  | 'orientation'

type SensorStatus = 'inactive' | 'active' | 'unavailable' | 'error'

type AnyLive = Record<string, unknown>

function normalizeVector3(d: SensorData): AnyLive {
  return { x: d.x, y: d.y, z: d.z, timestamp: d.timestamp }
}

function normalizeBarometer(d: BarometerData): AnyLive {
  return { pressure: d.pressure, timestamp: d.timestamp }
}

function normalizeOrientation(d: OrientationData): AnyLive {
  return {
    qx: d.qx,
    qy: d.qy,
    qz: d.qz,
    qw: d.qw,
    pitch: d.pitch,
    roll: d.roll,
    yaw: d.yaw,
    timestamp: d.timestamp,
  }
}

function useLegacySensor<T extends Record<string, unknown>>(opts: {
  key: LegacyKey
  enabled: boolean
  type: keyof typeof SensorTypes
  subscribe: (onValue: (v: T) => void, onError: (e: unknown) => void) => () => void
  uiThrottleMs: number
}) {
  const { enabled, key, subscribe, type, uiThrottleMs } = opts
  const [live, setLive] = useState<T | null>(null)
  const [status, setStatus] = useState<SensorStatus>('inactive')
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const throttledLive = useThrottledValue(live, uiThrottleMs)
  
  React.useEffect(() => {
    if (!enabled) {
      setStatus('inactive')
      setErrorMessage(undefined)
      return
    }

    setUpdateIntervalForType(type, 100)
    setStatus('active')
    setErrorMessage(undefined)

    const unsubscribe = subscribe(
      (v) => setLive(v),
      (e) => {
        setStatus('error')
        setErrorMessage(e instanceof Error ? e.message : String(e))
      },
    )

    return () => {
      unsubscribe()
      setStatus('inactive')
    }
  }, [enabled, key, subscribe, type])

  return { live: throttledLive, status, errorMessage }
}

export function LegacyScreen() {
  const [enabled, setEnabled] = useState<Record<LegacyKey, boolean>>({
    accelerometer: false,
    gyroscope: false,
    magnetometer: false,
    barometer: false,
    gravity: false,
    orientation: false,
  })

  const accelSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = accelerometer.subscribe(
          (d) => onValue(normalizeVector3(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const accel = useLegacySensor<AnyLive>({
    key: 'accelerometer',
    enabled: enabled.accelerometer,
    type: 'accelerometer',
    uiThrottleMs: 100,
    subscribe: accelSubscribe,
  })

  const gyroSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = gyroscope.subscribe(
          (d) => onValue(normalizeVector3(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const gyro = useLegacySensor<AnyLive>({
    key: 'gyroscope',
    enabled: enabled.gyroscope,
    type: 'gyroscope',
    uiThrottleMs: 100,
    subscribe: gyroSubscribe,
  })

  const magSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = magnetometer.subscribe(
          (d) => onValue(normalizeVector3(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const mag = useLegacySensor<AnyLive>({
    key: 'magnetometer',
    enabled: enabled.magnetometer,
    type: 'magnetometer',
    uiThrottleMs: 150,
    subscribe: magSubscribe,
  })

  const baroSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = barometer.subscribe(
          (d) => onValue(normalizeBarometer(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const baro = useLegacySensor<AnyLive>({
    key: 'barometer',
    enabled: enabled.barometer,
    type: 'barometer',
    uiThrottleMs: 250,
    subscribe: baroSubscribe,
  })

  const gravSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = gravity.subscribe(
          (d) => onValue(normalizeVector3(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const grav = useLegacySensor<AnyLive>({
    key: 'gravity',
    enabled: enabled.gravity,
    type: 'gravity',
    uiThrottleMs: 150,
    subscribe: gravSubscribe,
  })

  const orientSubscribe = useMemo(
    () =>
      (onValue: (v: AnyLive) => void, onError: (e: unknown) => void) => {
        const sub = orientation.subscribe(
          (d) => onValue(normalizeOrientation(d)),
          (e) => onError(e),
        )
        return () => sub.unsubscribe()
      },
    [],
  )

  const orient = useLegacySensor<AnyLive>({
    key: 'orientation',
    enabled: enabled.orientation,
    type: 'orientation',
    uiThrottleMs: 150,
    subscribe: orientSubscribe,
  })

  const cards = useMemo(
    () =>
      [
        {
          key: 'accelerometer' as const,
          title: 'Accelerometro',
          data: accel,
        },
        {
          key: 'gyroscope' as const,
          title: 'Giroscopio',
          data: gyro,
        },
        {
          key: 'magnetometer' as const,
          title: 'Magnetometro',
          data: mag,
        },
        {
          key: 'barometer' as const,
          title: 'Barometro',
          data: baro,
        },
        {
          key: 'gravity' as const,
          title: 'Gravità',
          data: grav,
        },
        {
          key: 'orientation' as const,
          title: 'Orientamento',
          data: orient,
        },
      ],
    [accel, baro, grav, gyro, mag, orient],
  )

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <Text style={styles.h1}>Legacy</Text>
        <Text style={styles.p}>
          Sensori comuni Android/iOS con stream real-time e stato locale.
        </Text>
      </View>

      <View style={styles.list}>
        {cards.map((c) => (
          <SensorCard
            key={c.key}
            title={c.title}
            enabled={enabled[c.key]}
            status={c.data.status}
            errorMessage={c.data.errorMessage}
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
