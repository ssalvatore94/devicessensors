import React from 'react'
import { StyleSheet, View } from 'react-native'

function clamp01(n: number) {
  if (n <= 0) return 0
  if (n >= 1) return 1
  return n
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function smoothActivation(level: number, required: number) {
  if (required >= 1) return 0
  const t = (level - required) / (1 - required)
  return clamp01(t)
}

function mixColor(a: [number, number, number], b: [number, number, number], t: number) {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ] as const
}

function colorForIntensity(intensity: number) {
  const x = clamp01(intensity)

  const c0: [number, number, number] = [34, 197, 94]
  const c1: [number, number, number] = [234, 179, 8]
  const c2: [number, number, number] = [249, 115, 22]
  const c3: [number, number, number] = [239, 68, 68]

  if (x <= 0.5) {
    const [r, g, b] = mixColor(c0, c1, x / 0.5)
    return `rgb(${r},${g},${b})`
  }
  if (x <= 0.8) {
    const [r, g, b] = mixColor(c1, c2, (x - 0.5) / 0.3)
    return `rgb(${r},${g},${b})`
  }

  const [r, g, b] = mixColor(c2, c3, (x - 0.8) / 0.2)
  return `rgb(${r},${g},${b})`
}

type Props = {
  active: boolean
  level: number
  height?: number
  barsPerSide?: number
}

export function RGBWaveform({ active, level, height = 78, barsPerSide = 14 }: Props) {
  const totalBars = barsPerSide * 2 + 1
  const centerIndex = barsPerSide

  const rafRef = React.useRef<number | null>(null)
  const lastTsRef = React.useRef<number>(0)
  const phaseRef = React.useRef<number>(0)
  const targetLevelRef = React.useRef<number>(0)
  const smoothedLevelRef = React.useRef<number>(0)

  const [bars, setBars] = React.useState(() => new Array<number>(totalBars).fill(0.12))

  React.useEffect(() => {
    targetLevelRef.current = clamp01(level)
  }, [level])

  React.useEffect(() => {
    if (!active) {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      lastTsRef.current = 0
      phaseRef.current = 0
      smoothedLevelRef.current = 0
      setBars(new Array<number>(totalBars).fill(0.12))
      return
    }

    const tauMs = 90
    const tick = (ts: number) => {
      if (!active) return
      const last = lastTsRef.current
      const dt = last > 0 ? Math.min(64, ts - last) : 16
      lastTsRef.current = ts

      const alpha = 1 - Math.exp(-dt / tauMs)
      const target = targetLevelRef.current
      const prev = smoothedLevelRef.current
      const next = prev + (target - prev) * alpha
      smoothedLevelRef.current = next

      phaseRef.current = (phaseRef.current + (dt / 1000) * 7.5) % (Math.PI * 2)
      const phase = phaseRef.current

      const base = 0.16
      const max = 1

      const nextBars = new Array<number>(totalBars)
      for (let i = 0; i < totalBars; i++) {
        const dist = Math.abs(i - centerIndex)
        const d01 = centerIndex === 0 ? 0 : dist / centerIndex
        const required = Math.pow(d01, 1.7) * 0.82
        const act = smoothActivation(next, required)

        const idle = (1 - d01) * (0.08 + 0.06 * Math.sin(phase * 1.2 + d01 * 1.7))
        const wave = 0.62 + 0.38 * Math.sin(phase - d01 * 5.2)
        const amp = clamp01(base + idle + act * (0.18 + next * 0.82) * wave)
        nextBars[i] = lerp(0.08, max, amp)
      }
      setBars(nextBars)

      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [active, centerIndex, totalBars])

  return (
    <View style={[styles.shell, { height }]}>
      <View style={styles.barRow}>
        {bars.map((v, idx) => {
          const intensity = clamp01(v)
          const color = colorForIntensity(intensity)
          return (
            <View
              key={idx}
              style={[
                styles.bar,
                {
                  backgroundColor: color,
                  opacity: 0.55 + intensity * 0.45,
                  transform: [{ scaleY: 0.2 + intensity * 0.8 }],
                },
              ]}
            />
          )
        })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  shell: {
    borderRadius: 12,
    backgroundColor: '#0b0b0f',
    paddingHorizontal: 10,
    paddingVertical: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1d1d26',
  },
  barRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bar: {
    width: 6,
    height: 44,
    borderRadius: 999,
  },
})
