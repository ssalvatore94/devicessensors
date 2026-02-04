import { useEffect, useRef, useState } from 'react'

export function useThrottledValue<T>(value: T, throttleMs: number) {
  const [throttled, setThrottled] = useState<T>(value)
  const lastEmitRef = useRef(0)
  const pendingRef = useRef<T | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const now = Date.now()
    const elapsed = now - lastEmitRef.current

    if (elapsed >= throttleMs) {
      lastEmitRef.current = now
      setThrottled(value)
      return
    }

    pendingRef.current = value
    if (timerRef.current) return

    timerRef.current = setTimeout(() => {
      timerRef.current = null
      const next = pendingRef.current
      pendingRef.current = null
      if (next == null) return
      lastEmitRef.current = Date.now()
      setThrottled(next)
    }, throttleMs - elapsed)

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [throttleMs, value])

  return throttled
}

