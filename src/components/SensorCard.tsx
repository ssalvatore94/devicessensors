import React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

function formatNumber(n: number) {
  if (!Number.isFinite(n)) return String(n)
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(6).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

function formatScalar(v: unknown): string {
  if (v == null) return '—'
  if (typeof v === 'number') return formatNumber(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'string') return v
  if (v instanceof Date) return v.toISOString()

  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

function formatRecord(rec: Record<string, unknown>): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(rec)) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`)
        continue
      }
      value.forEach((item, idx) => {
        lines.push(`${key}[${idx}]: ${formatScalar(item)}`)
      })
      continue
    }

    lines.push(`${key}: ${formatScalar(value)}`)
  }
  return lines.length > 0 ? lines.join('\n') : '—'
}

type Props = {
  title: string
  subtitle?: string
  enabled: boolean
  status: 'inactive' | 'active' | 'unavailable' | 'error'
  errorMessage?: string
  liveValue?: Record<string, unknown> | null
  liveTopContent?: React.ReactNode
  headerActions?: React.ReactNode
  onToggle: () => void
}

export function SensorCard({
  title,
  subtitle,
  enabled,
  status,
  errorMessage,
  liveValue,
  liveTopContent,
  headerActions,
  onToggle,
}: Props) {
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>{title}</Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>

        {headerActions ? <View style={styles.headerActions}>{headerActions}</View> : null}

        <Pressable
          accessibilityRole="button"
          onPress={onToggle}
          style={[styles.button, enabled ? styles.buttonOn : styles.buttonOff]}
        >
          <Text style={[styles.buttonText, enabled ? styles.buttonTextOn : styles.buttonTextOff]}>
            {enabled ? 'Stop' : 'Start'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>Stato</Text>
        <Text style={styles.value}>{status}</Text>
      </View>

      {errorMessage ? (
        <View style={styles.row}>
          <Text style={styles.label}>Errore</Text>
          <Text style={[styles.value, styles.error]} numberOfLines={3}>
            {errorMessage}
          </Text>
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Live</Text>
        {liveTopContent ? <View style={styles.liveTop}>{liveTopContent}</View> : null}
        <Text style={styles.mono} numberOfLines={6}>
          {liveValue ? formatRecord(liveValue) : '—'}
        </Text>
      </View>

      
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: '#e6e6e6',
    borderRadius: 12,
    padding: 12,
    backgroundColor: '#fff',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerText: {
    flex: 1,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111',
  },
  subtitle: {
    marginTop: 2,
    fontSize: 12,
    color: '#666',
  },
  button: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  buttonOn: {
    backgroundColor: '#111',
  },
  buttonOff: {
    backgroundColor: '#efefef',
  },
  buttonText: {
    fontWeight: '700',
  },
  buttonTextOn: {
    color: '#fff',
  },
  buttonTextOff: {
    color: '#111',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 12,
  },
  label: {
    color: '#444',
    fontWeight: '600',
  },
  value: {
    color: '#111',
    flex: 1,
    textAlign: 'right',
  },
  error: {
    color: '#b00020',
  },
  section: {
    marginTop: 10,
  },
  sectionTitle: {
    fontWeight: '700',
    color: '#111',
    marginBottom: 6,
  },
  liveTop: {
    marginBottom: 10,
  },
  mono: {
    fontFamily: 'Menlo',
    fontSize: 12,
    color: '#222',
  },
})
