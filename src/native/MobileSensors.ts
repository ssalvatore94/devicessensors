import { NativeEventEmitter, NativeModules, Platform } from 'react-native'

const MobileSensors = NativeModules.MobileSensors

export type MobileSensorsAndroidPayload = {
  type: number
  stringType?: string
  name: string
  timestampNs: number
  values: number[]
  accuracy: number
}

export type MobileSensorsErrorPayload = {
  code: string
  message: string
}

export type IOSPedometerPayload = {
  steps: number
  distance: number
  floorsAscended: number
  floorsDescended: number
}

export type IOSAltimeterPayload = {
  relativeAltitude: number
  pressure: number
}

export type IOSActivityPayload = {
  stationary: boolean
  walking: boolean
  running: boolean
  automotive: boolean
  cycling: boolean
  unknown: boolean
  confidence: number
}

export type MobileSensorsLocationPayload = {
  provider?: string
  latitude: number
  longitude: number
  accuracy?: number
  altitude?: number
  speed?: number
  bearing?: number
  timestampMs?: number
}

export type MobileSensorsMicrophonePayload = {
  rms?: number
  db?: number
  normalized?: number
  timestampMs?: number
  peakDb?: number
}

export type MobileSensorsAudioPlaybackPayload = {
  state: 'playing' | 'paused'
  positionMs: number
  durationMs: number
}

export type MobileSensorsAudioPlaybackEndedPayload = {
  positionMs: number
  durationMs: number
}

export type StartAudioRecordingResult = {
  filePath: string
}

export type StopAudioRecordingResult = {
  filePath: string
  durationMs: number
  gainApplied?: number
  peakBefore?: number
  peakAfter?: number
  sampleRateHz?: number
  channels?: number
  bitDepth?: number
}

export type WavStats = {
  sampleRateHz: number
  channels: number
  bitDepth: number
  peak: number
  rms: number
  peakDb: number
  rmsDb: number
}

export const mobileSensorsEmitter = MobileSensors
  ? new NativeEventEmitter(MobileSensors)
  : new NativeEventEmitter()

export function isMobileSensorsAvailable() {
  return !!MobileSensors
}

export const ANDROID_SENSOR_STRING_TYPE = {
  ACCELEROMETER: 'android.sensor.accelerometer',
  AMBIENT_TEMPERATURE: 'android.sensor.ambient_temperature',
  GRAVITY: 'android.sensor.gravity',
  GYROSCOPE: 'android.sensor.gyroscope',
  LIGHT: 'android.sensor.light',
  LINEAR_ACCELERATION: 'android.sensor.linear_acceleration',
  MAGNETIC_FIELD: 'android.sensor.magnetic_field',
  ORIENTATION: 'android.sensor.orientation',
  PRESSURE: 'android.sensor.pressure',
  PROXIMITY: 'android.sensor.proximity',
  RELATIVE_HUMIDITY: 'android.sensor.relative_humidity',
  ROTATION_VECTOR: 'android.sensor.rotation_vector',
  STEP_COUNTER: 'android.sensor.step_counter',
  TEMPERATURE: 'android.sensor.temperature',
} as const

export async function androidStartByStringType(stringType: string, samplingPeriodUs: number) {
  if (Platform.OS !== 'android') return
  if (!MobileSensors?.startByStringType) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.startByStringType(stringType, samplingPeriodUs)
}

export async function androidStopByStringType(stringType: string) {
  if (Platform.OS !== 'android') return
  if (!MobileSensors?.stopByStringType) return
  await MobileSensors.stopByStringType(stringType)
}

export async function androidStop() {
  if (Platform.OS !== 'android') return
  if (!MobileSensors?.stop) return
  await MobileSensors.stop()
}

export async function startMicrophone(sampleRateHz: number = 16000) {
  if (!MobileSensors?.startMicrophone) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.startMicrophone(sampleRateHz)
}

export async function stopMicrophone() {
  if (!MobileSensors?.stopMicrophone) return
  await MobileSensors.stopMicrophone()
}

export async function getRecordingsDirectory(): Promise<string> {
  if (!MobileSensors?.getRecordingsDirectory) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.getRecordingsDirectory()
}

export async function startAudioRecording(options?: { sampleRateHz?: number }): Promise<StartAudioRecordingResult> {
  if (!MobileSensors?.startAudioRecording) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.startAudioRecording(options ?? {})
}

export async function stopAudioRecording(): Promise<StopAudioRecordingResult> {
  if (!MobileSensors?.stopAudioRecording) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.stopAudioRecording()
}

export async function deleteRecording(filePath: string): Promise<void> {
  if (!MobileSensors?.deleteRecording) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.deleteRecording(filePath)
}

export async function deleteAllRecordings(): Promise<void> {
  if (!MobileSensors?.deleteAllRecordings) return
  await MobileSensors.deleteAllRecordings()
}

export async function getWavWaveform(filePath: string, bars: number): Promise<number[]> {
  if (!MobileSensors?.getWavWaveform) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.getWavWaveform(filePath, bars)
}

export async function getWavStats(filePath: string): Promise<WavStats> {
  if (!MobileSensors?.getWavStats) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.getWavStats(filePath)
}

export async function startAudioPlayback(filePath: string): Promise<{ durationMs: number }> {
  if (!MobileSensors?.startAudioPlayback) throw new Error('E_MODULE_UNAVAILABLE')
  return MobileSensors.startAudioPlayback(filePath)
}

export async function pauseAudioPlayback(): Promise<void> {
  if (!MobileSensors?.pauseAudioPlayback) return
  await MobileSensors.pauseAudioPlayback()
}

export async function resumeAudioPlayback(): Promise<void> {
  if (!MobileSensors?.resumeAudioPlayback) return
  await MobileSensors.resumeAudioPlayback()
}

export async function stopAudioPlayback(): Promise<void> {
  if (!MobileSensors?.stopAudioPlayback) return
  await MobileSensors.stopAudioPlayback()
}

export async function seekAudioPlayback(positionMs: number): Promise<void> {
  if (!MobileSensors?.seekAudioPlayback) return
  await MobileSensors.seekAudioPlayback(positionMs)
}

export async function setAudioPlaybackVolume(volume01: number): Promise<void> {
  if (!MobileSensors?.setAudioPlaybackVolume) return
  await MobileSensors.setAudioPlaybackVolume(volume01)
}

export async function startLocationUpdates(minTimeMs: number, minDistanceM: number) {
  if (Platform.OS === 'android') {
    if (!MobileSensors?.startLocationUpdates) throw new Error('E_MODULE_UNAVAILABLE')
    await MobileSensors.startLocationUpdates(minTimeMs, minDistanceM)
    return
  }

  if (Platform.OS === 'ios') {
    if (!MobileSensors?.startLocation) throw new Error('E_MODULE_UNAVAILABLE')
    await MobileSensors.startLocation()
  }
}

export async function stopLocationUpdates() {
  if (Platform.OS === 'android') {
    if (!MobileSensors?.stopLocationUpdates) return
    await MobileSensors.stopLocationUpdates()
    return
  }

  if (Platform.OS === 'ios') {
    if (!MobileSensors?.stopLocation) return
    await MobileSensors.stopLocation()
  }
}

export async function iosStartPedometer() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.startPedometer) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.startPedometer()
}

export async function iosStopPedometer() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.stopPedometer) return
  await MobileSensors.stopPedometer()
}

export async function iosStartAltimeter() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.startAltimeter) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.startAltimeter()
}

export async function iosStopAltimeter() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.stopAltimeter) return
  await MobileSensors.stopAltimeter()
}

export async function iosStartActivity() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.startActivity) throw new Error('E_MODULE_UNAVAILABLE')
  await MobileSensors.startActivity()
}

export async function iosStopActivity() {
  if (Platform.OS !== 'ios') return
  if (!MobileSensors?.stopActivity) return
  await MobileSensors.stopActivity()
}
