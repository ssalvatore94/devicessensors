package com.sensortestapimobile.sensors

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Criteria
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

class MobileSensorsModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), SensorEventListener {

  private val sensorManager = reactContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val activeSensorsByStringType = mutableMapOf<String, Sensor>()

  private var audioRecord: AudioRecord? = null
  private var micThread: Thread? = null
  private val micRunning = AtomicBoolean(false)
  private var micLastEmitMs: Long = 0
  private var micEmitIntervalMs: Long = 33

  private var isAudioRecordingActive: Boolean = false
  private var recordingFile: File? = null
  private var recordingOut: FileOutputStream? = null
  private var recordingBytesWritten: Long = 0
  private var recordingSampleRateHz: Int = 16000

  private var mediaPlayer: MediaPlayer? = null
  private var playbackHandler: Handler? = null
  private var playbackTicker: Runnable? = null
  private var audioPlaybackVolume: Float = 1.0f

  private val locationManager = reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private var locationListener: LocationListener? = null
  private var activeLocationProvider: String? = null

  override fun getName(): String = "MobileSensors"

  override fun onCatalystInstanceDestroy() {
    super.onCatalystInstanceDestroy()
    stopAudioPlaybackInternal()
    stopAudioRecordingInternal()
    deleteAllRecordingsInternal()
  }

  private fun recordingsDir(): File {
    val dir = File(reactContext.filesDir, "recordings")
    if (!dir.exists()) {
      dir.mkdirs()
    }
    return dir
  }

  private fun sanitizeFilePath(input: String): String {
    return if (input.startsWith("file://")) input.removePrefix("file://") else input
  }

  private fun writeWavHeader(out: FileOutputStream, sampleRateHz: Int, channels: Int, bitsPerSample: Int) {
    val byteRate = sampleRateHz * channels * bitsPerSample / 8
    val blockAlign = (channels * bitsPerSample / 8).toShort()
    val header = ByteArray(44)
    fun putAscii(offset: Int, s: String) {
      val b = s.toByteArray(Charsets.US_ASCII)
      System.arraycopy(b, 0, header, offset, b.size)
    }
    fun putIntLE(offset: Int, v: Int) {
      header[offset] = (v and 0xFF).toByte()
      header[offset + 1] = ((v shr 8) and 0xFF).toByte()
      header[offset + 2] = ((v shr 16) and 0xFF).toByte()
      header[offset + 3] = ((v shr 24) and 0xFF).toByte()
    }
    fun putShortLE(offset: Int, v: Short) {
      header[offset] = (v.toInt() and 0xFF).toByte()
      header[offset + 1] = ((v.toInt() shr 8) and 0xFF).toByte()
    }

    putAscii(0, "RIFF")
    putIntLE(4, 36)
    putAscii(8, "WAVE")
    putAscii(12, "fmt ")
    putIntLE(16, 16)
    putShortLE(20, 1)
    putShortLE(22, channels.toShort())
    putIntLE(24, sampleRateHz)
    putIntLE(28, byteRate)
    putShortLE(32, blockAlign)
    putShortLE(34, bitsPerSample.toShort())
    putAscii(36, "data")
    putIntLE(40, 0)
    out.write(header)
  }

  private fun finalizeWavHeader(file: File, dataBytes: Long) {
    val raf = RandomAccessFile(file, "rw")
    val riffSize = (36L + dataBytes).toInt()
    raf.seek(4)
    raf.write(byteArrayOf(
      (riffSize and 0xFF).toByte(),
      ((riffSize shr 8) and 0xFF).toByte(),
      ((riffSize shr 16) and 0xFF).toByte(),
      ((riffSize shr 24) and 0xFF).toByte(),
    ))
    raf.seek(40)
    val dataSize = dataBytes.toInt()
    raf.write(byteArrayOf(
      (dataSize and 0xFF).toByte(),
      ((dataSize shr 8) and 0xFF).toByte(),
      ((dataSize shr 16) and 0xFF).toByte(),
      ((dataSize shr 24) and 0xFF).toByte(),
    ))
    raf.close()
  }

  private data class WavInfo(
    val sampleRateHz: Int,
    val channels: Int,
    val bitDepth: Int,
    val dataOffset: Long,
    val dataSize: Long,
  )

  private fun readUInt16LE(buf: ByteArray, offset: Int): Int {
    val b0 = buf[offset].toInt() and 0xFF
    val b1 = buf[offset + 1].toInt() and 0xFF
    return b0 or (b1 shl 8)
  }

  private fun readUInt32LE(buf: ByteArray, offset: Int): Long {
    val b0 = buf[offset].toLong() and 0xFF
    val b1 = buf[offset + 1].toLong() and 0xFF
    val b2 = buf[offset + 2].toLong() and 0xFF
    val b3 = buf[offset + 3].toLong() and 0xFF
    return b0 or (b1 shl 8) or (b2 shl 16) or (b3 shl 24)
  }

  private fun parseWavInfo(file: File): WavInfo? {
    val raf = try {
      RandomAccessFile(file, "r")
    } catch (_: Exception) {
      return null
    }

    try {
      val header = ByteArray(12)
      if (raf.read(header) != 12) {
        raf.close()
        return null
      }

      var sampleRateHz = 0
      var channels = 1
      var bitDepth = 16

      var dataOffset = -1L
      var dataSize = -1L

      while (raf.filePointer + 8 <= raf.length()) {
        val chunk = ByteArray(8)
        raf.readFully(chunk)
        val id = String(chunk, 0, 4, Charsets.US_ASCII)
        val size = readUInt32LE(chunk, 4)
        val payloadStart = raf.filePointer

        if (id == "fmt " && size >= 16) {
          val fmt = ByteArray(16)
          raf.readFully(fmt)
          channels = readUInt16LE(fmt, 2)
          sampleRateHz = readUInt32LE(fmt, 4).toInt()
          bitDepth = readUInt16LE(fmt, 14)
          raf.seek(payloadStart + size)
        } else if (id == "data") {
          dataOffset = raf.filePointer
          dataSize = size
          break
        } else {
          raf.seek(payloadStart + size)
        }

        if (size % 2L == 1L) {
          raf.seek(raf.filePointer + 1L)
        }
      }

      raf.close()
      if (dataOffset < 0 || dataSize <= 0) return null
      return WavInfo(sampleRateHz, channels, bitDepth, dataOffset, dataSize)
    } catch (_: Exception) {
      try {
        raf.close()
      } catch (_: Exception) {
      }
      return null
    }
  }

  private fun computeWavPeakRms(file: File, info: WavInfo): Pair<Double, Double>? {
    if (info.bitDepth != 16) return Pair(0.0, 0.0)
    val raf = try {
      RandomAccessFile(file, "r")
    } catch (_: Exception) {
      return null
    }

    try {
      val end = min(raf.length(), info.dataOffset + info.dataSize)
      if (end <= info.dataOffset) {
        raf.close()
        return null
      }

      raf.seek(info.dataOffset)
      val buf = ByteArray(8192)
      var peak = 0.0
      var sumSquares = 0.0
      var count = 0L
      while (raf.filePointer < end) {
        val remaining = (end - raf.filePointer).toInt()
        val toRead = min(buf.size, remaining)
        val n = raf.read(buf, 0, toRead)
        if (n <= 0) break
        var i = 0
        while (i + 1 < n) {
          val lo = buf[i].toInt() and 0xFF
          val hi = buf[i + 1].toInt()
          val sample = (hi shl 8) or lo
          val s = sample.toShort().toInt()
          val v = s.toDouble() / 32768.0
          val a = kotlin.math.abs(v)
          if (a > peak) peak = a
          sumSquares += v * v
          count += 1
          i += 2
        }
      }
      raf.close()
      val rms = if (count > 0) sqrt(sumSquares / count.toDouble()) else 0.0
      return Pair(peak, rms)
    } catch (_: Exception) {
      try {
        raf.close()
      } catch (_: Exception) {
      }
      return null
    }
  }

  private data class NormalizeResult(
    val gainApplied: Double,
    val peakBefore: Double,
    val peakAfter: Double,
    val sampleRateHz: Int,
    val channels: Int,
    val bitDepth: Int,
  )

  private fun normalizeWavIfNeeded(file: File, targetPeak: Double = 0.9, maxGain: Double = 4.0): NormalizeResult? {
    val info = parseWavInfo(file) ?: return null
    val stats = computeWavPeakRms(file, info) ?: return null
    val peakBefore = stats.first

    if (info.bitDepth != 16) {
      return NormalizeResult(1.0, peakBefore, peakBefore, info.sampleRateHz, info.channels, info.bitDepth)
    }

    if (peakBefore <= 0.000001) {
      return NormalizeResult(1.0, peakBefore, peakBefore, info.sampleRateHz, info.channels, info.bitDepth)
    }

    val desiredGain = targetPeak / peakBefore
    val gain = min(maxGain, max(1.0, desiredGain))
    if (gain < 1.05) {
      return NormalizeResult(1.0, peakBefore, peakBefore, info.sampleRateHz, info.channels, info.bitDepth)
    }

    val raf = try {
      RandomAccessFile(file, "rw")
    } catch (_: Exception) {
      return NormalizeResult(1.0, peakBefore, peakBefore, info.sampleRateHz, info.channels, info.bitDepth)
    }

    try {
      val end = min(raf.length(), info.dataOffset + info.dataSize)
      raf.seek(info.dataOffset)
      val inBuf = ByteArray(8192)
      val outBuf = ByteArray(8192)
      while (raf.filePointer < end) {
        val remaining = (end - raf.filePointer).toInt()
        val toRead = min(inBuf.size, remaining)
        val startPos = raf.filePointer
        val n = raf.read(inBuf, 0, toRead)
        if (n <= 0) break
        var i = 0
        while (i + 1 < n) {
          val lo = inBuf[i].toInt() and 0xFF
          val hi = inBuf[i + 1].toInt()
          val sample = (hi shl 8) or lo
          val s = sample.toShort().toInt()
          val scaled = (s.toDouble() * gain).toInt()
          val clipped = max(-32768, min(32767, scaled))
          outBuf[i] = (clipped and 0xFF).toByte()
          outBuf[i + 1] = ((clipped shr 8) and 0xFF).toByte()
          i += 2
        }

        raf.seek(startPos)
        raf.write(outBuf, 0, n)
        raf.seek(startPos + n)
      }
      raf.close()
    } catch (_: Exception) {
      try {
        raf.close()
      } catch (_: Exception) {
      }
      return NormalizeResult(1.0, peakBefore, peakBefore, info.sampleRateHz, info.channels, info.bitDepth)
    }

    val after = computeWavPeakRms(file, info)
    val peakAfter = after?.first ?: peakBefore
    return NormalizeResult(gain, peakBefore, peakAfter, info.sampleRateHz, info.channels, info.bitDepth)
  }

  private fun stopAudioRecordingInternal() {
    if (!isAudioRecordingActive) return
    isAudioRecordingActive = false
    micRunning.set(false)
    val thread = micThread
    if (thread != null) {
      try {
        thread.join(500)
      } catch (_: Exception) {
      }
    }
    micThread = null

    val r = audioRecord
    audioRecord = null
    if (r != null) {
      try {
        r.stop()
      } catch (_: Exception) {
      }
      try {
        r.release()
      } catch (_: Exception) {
      }
    }

    val out = recordingOut
    recordingOut = null
    try {
      out?.flush()
    } catch (_: Exception) {
    }
    try {
      out?.close()
    } catch (_: Exception) {
    }

    val f = recordingFile
    val bytes = recordingBytesWritten
    recordingFile = null
    recordingBytesWritten = 0
    if (f != null) {
      try {
        finalizeWavHeader(f, bytes)
      } catch (_: Exception) {
      }
    }
  }

  private fun stopAudioPlaybackInternal() {
    playbackTicker?.let { playbackHandler?.removeCallbacks(it) }
    playbackTicker = null
    playbackHandler = null

    val p = mediaPlayer
    mediaPlayer = null
    if (p != null) {
      try {
        p.stop()
      } catch (_: Exception) {
      }
      try {
        p.release()
      } catch (_: Exception) {
      }
    }
  }

  private fun deleteAllRecordingsInternal() {
    val dir = recordingsDir()
    val files = dir.listFiles() ?: return
    files.forEach { f ->
      try {
        f.delete()
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun start(sensorType: Int, samplingPeriodUs: Int, promise: Promise) {
    val sensor = sensorManager.getDefaultSensor(sensorType)
    if (sensor == null) {
      promise.reject("E_SENSOR_UNAVAILABLE", "Sensor type $sensorType non disponibile")
      return
    }

    val key = sensor.stringType
    val existing = activeSensorsByStringType[key]
    if (existing != null) {
      sensorManager.unregisterListener(this, existing)
      activeSensorsByStringType.remove(key)
    }

    val ok = sensorManager.registerListener(this, sensor, samplingPeriodUs)
    if (!ok) {
      promise.reject("E_SENSOR_REGISTER", "Impossibile registrare il listener per $sensorType")
      return
    }

    activeSensorsByStringType[key] = sensor

    promise.resolve(null)
  }

  @ReactMethod
  fun startByStringType(stringType: String, samplingPeriodUs: Int, promise: Promise) {
    val sensor = sensorManager.getSensorList(Sensor.TYPE_ALL).firstOrNull { it.stringType == stringType }
    if (sensor == null) {
      promise.reject("E_SENSOR_UNAVAILABLE", "Sensor stringType '$stringType' non disponibile")
      return
    }

    val existing = activeSensorsByStringType[stringType]
    if (existing != null) {
      sensorManager.unregisterListener(this, existing)
      activeSensorsByStringType.remove(stringType)
    }

    val ok = sensorManager.registerListener(this, sensor, samplingPeriodUs)
    if (!ok) {
      promise.reject("E_SENSOR_REGISTER", "Impossibile registrare il listener per '$stringType'")
      return
    }

    activeSensorsByStringType[stringType] = sensor

    promise.resolve(null)
  }

  @ReactMethod
  fun stopByStringType(stringType: String) {
    val sensor = activeSensorsByStringType.remove(stringType) ?: return
    sensorManager.unregisterListener(this, sensor)
  }

  @ReactMethod
  fun stop() {
    activeSensorsByStringType.values.forEach { s -> sensorManager.unregisterListener(this, s) }
    activeSensorsByStringType.clear()
  }

  @ReactMethod
  fun startMicrophone(sampleRateHz: Int, promise: Promise) {
    if (isAudioRecordingActive) {
      promise.resolve(null)
      return
    }
    stopMicrophone()

    val rate = if (sampleRateHz > 0) sampleRateHz else 16000
    val minBuf = AudioRecord.getMinBufferSize(
      rate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT
    )
    if (minBuf == AudioRecord.ERROR || minBuf == AudioRecord.ERROR_BAD_VALUE) {
      promise.reject("E_MIC_CONFIG", "Impossibile calcolare buffer size")
      return
    }

    val record = AudioRecord(
      MediaRecorder.AudioSource.MIC,
      rate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      minBuf
    )

    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      promise.reject("E_MIC_INIT", "AudioRecord non inizializzato")
      return
    }

    audioRecord = record
    micEmitIntervalMs = 33
    micLastEmitMs = 0
    micRunning.set(true)

    record.startRecording()

    val bufferShorts = max(1024, minBuf / 2)
    val buf = ShortArray(bufferShorts)

    val t = Thread {
      while (micRunning.get()) {
        val r = audioRecord ?: break
        val n = try {
          r.read(buf, 0, buf.size)
        } catch (_: Exception) {
          0
        }
        if (n <= 0) continue

        var sum = 0.0
        for (i in 0 until n) {
          val s = buf[i].toDouble() / 32768.0
          sum += s * s
        }
        val rms = sqrt(sum / n.toDouble())
        val db = 20.0 * (ln(max(1e-9, rms)) / ln(10.0))
        val normalized = ((max(-60.0, min(0.0, db)) + 60.0) / 60.0)

        val now = SystemClock.elapsedRealtime()
        if (now - micLastEmitMs < micEmitIntervalMs) continue
        micLastEmitMs = now

        val payload = Arguments.createMap().apply {
          putDouble("rms", rms)
          putDouble("db", db)
          putDouble("normalized", normalized)
          putDouble("timestampMs", now.toDouble())
        }

        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onMicrophoneLevel", payload)
      }
    }
    micThread = t
    t.start()

    promise.resolve(null)
  }

  @ReactMethod
  fun stopMicrophone() {
    if (isAudioRecordingActive) return
    micRunning.set(false)
    val thread = micThread
    if (thread != null) {
      try {
        thread.join(250)
      } catch (_: Exception) {
      }
    }
    micThread = null

    val r = audioRecord
    audioRecord = null
    if (r != null) {
      try {
        r.stop()
      } catch (_: Exception) {
      }
      try {
        r.release()
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun getRecordingsDirectory(promise: Promise) {
    try {
      val dir = recordingsDir()
      promise.resolve(dir.absolutePath)
    } catch (e: Exception) {
      promise.reject("E_RECORDINGS_DIR", e.message)
    }
  }

  @ReactMethod
  fun startAudioRecording(options: ReadableMap, promise: Promise) {
    if (isAudioRecordingActive) {
      promise.reject("E_RECORDING_ACTIVE", "Registrazione già attiva")
      return
    }

    stopMicrophone()

    val sampleRateHz = if (options.hasKey("sampleRateHz")) options.getInt("sampleRateHz") else 16000
    val rate = if (sampleRateHz > 0) sampleRateHz else 16000
    val minBuf = AudioRecord.getMinBufferSize(
      rate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT
    )
    if (minBuf == AudioRecord.ERROR || minBuf == AudioRecord.ERROR_BAD_VALUE) {
      promise.reject("E_MIC_CONFIG", "Impossibile calcolare buffer size")
      return
    }

    val record = AudioRecord(
      MediaRecorder.AudioSource.MIC,
      rate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      minBuf
    )

    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      promise.reject("E_MIC_INIT", "AudioRecord non inizializzato")
      return
    }

    val dir = recordingsDir()
    val formatter = SimpleDateFormat("ddMMyyyy_HHmmss", Locale.US)
    val name = "recording_${formatter.format(Date())}.wav"
    val file = File(dir, name)

    val out = try {
      FileOutputStream(file)
    } catch (e: Exception) {
      record.release()
      promise.reject("E_RECORD", e.message)
      return
    }

    try {
      writeWavHeader(out, rate, 1, 16)
    } catch (e: Exception) {
      try {
        out.close()
      } catch (_: Exception) {
      }
      record.release()
      promise.reject("E_RECORD", e.message)
      return
    }

    audioRecord = record
    recordingFile = file
    recordingOut = out
    recordingBytesWritten = 0
    recordingSampleRateHz = rate
    isAudioRecordingActive = true

    micEmitIntervalMs = 33
    micLastEmitMs = 0
    micRunning.set(true)
    record.startRecording()

    val bufferShorts = max(1024, minBuf / 2)
    val buf = ShortArray(bufferShorts)
    val byteBuf = ByteArray(bufferShorts * 2)
    val t = Thread {
      while (micRunning.get()) {
        val r = audioRecord ?: break
        val o = recordingOut ?: break
        val n = try {
          r.read(buf, 0, buf.size)
        } catch (_: Exception) {
          0
        }
        if (n <= 0) continue

        var sum = 0.0
        for (i in 0 until n) {
          val s = buf[i].toDouble() / 32768.0
          sum += s * s
          val v = buf[i].toInt()
          byteBuf[i * 2] = (v and 0xFF).toByte()
          byteBuf[i * 2 + 1] = ((v shr 8) and 0xFF).toByte()
        }
        try {
          o.write(byteBuf, 0, n * 2)
          recordingBytesWritten += (n * 2).toLong()
        } catch (_: Exception) {
          break
        }

        val rms = sqrt(sum / n.toDouble())
        val db = 20.0 * (ln(max(1e-9, rms)) / ln(10.0))
        val normalized = ((max(-60.0, min(0.0, db)) + 60.0) / 60.0)

        val now = SystemClock.elapsedRealtime()
        if (now - micLastEmitMs >= micEmitIntervalMs) {
          micLastEmitMs = now
          val payload = Arguments.createMap().apply {
            putDouble("rms", rms)
            putDouble("db", db)
            putDouble("normalized", normalized)
            putDouble("timestampMs", now.toDouble())
          }
          reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("mobileSensors:onMicrophoneLevel", payload)
        }
      }

      reactContext.runOnUiQueueThread {
        stopAudioRecordingInternal()
      }
    }

    micThread = t
    t.start()

    val res = Arguments.createMap().apply {
      putString("filePath", file.absolutePath)
    }
    promise.resolve(res)
  }

  @ReactMethod
  fun stopAudioRecording(promise: Promise) {
    if (!isAudioRecordingActive) {
      promise.reject("E_NOT_RECORDING", "Nessuna registrazione attiva")
      return
    }

    val file = recordingFile
    val bytes = recordingBytesWritten
    val sampleRate = recordingSampleRateHz
    stopAudioRecordingInternal()

    val durationMs = if (sampleRate > 0) {
      val samples = bytes / 2L
      (samples.toDouble() / sampleRate.toDouble()) * 1000.0
    } else {
      0.0
    }

    val normalize = if (file != null && file.exists()) normalizeWavIfNeeded(file) else null

    val res = Arguments.createMap().apply {
      putString("filePath", file?.absolutePath)
      putDouble("durationMs", durationMs)
      if (normalize != null) {
        putDouble("gainApplied", normalize.gainApplied)
        putDouble("peakBefore", normalize.peakBefore)
        putDouble("peakAfter", normalize.peakAfter)
        putInt("sampleRateHz", normalize.sampleRateHz)
        putInt("channels", normalize.channels)
        putInt("bitDepth", normalize.bitDepth)
      }
    }
    promise.resolve(res)
  }

  @ReactMethod
  fun deleteRecording(filePath: String, promise: Promise) {
    try {
      val p = sanitizeFilePath(filePath)
      File(p).delete()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_DELETE", e.message)
    }
  }

  @ReactMethod
  fun deleteAllRecordings(promise: Promise) {
    deleteAllRecordingsInternal()
    promise.resolve(null)
  }

  @ReactMethod
  fun getWavWaveform(filePath: String, bars: Int, promise: Promise) {
    val p = sanitizeFilePath(filePath)
    val file = File(p)
    if (!file.exists()) {
      promise.reject("E_WAV", "File non trovato")
      return
    }

    try {
      val raf = RandomAccessFile(file, "r")
      val header = ByteArray(12)
      raf.readFully(header)
      var dataOffset = -1L
      var dataSize = -1L
      while (raf.filePointer + 8 <= raf.length()) {
        val chunk = ByteArray(8)
        raf.readFully(chunk)
        val id = String(chunk, 0, 4, Charsets.US_ASCII)
        val size = ByteBuffer.wrap(chunk, 4, 4).order(ByteOrder.LITTLE_ENDIAN).int.toLong()
        if (id == "data") {
          dataOffset = raf.filePointer
          dataSize = size
          break
        }
        raf.seek(raf.filePointer + size)
      }

      if (dataOffset < 0 || dataSize <= 0) {
        raf.close()
        promise.resolve(Arguments.createArray())
        return
      }

      val totalSamples = (dataSize / 2L).toInt()
      if (totalSamples <= 0) {
        raf.close()
        promise.resolve(Arguments.createArray())
        return
      }

      val barCount = max(1, bars)
      val samplesPerBar = max(1, totalSamples / barCount)
      raf.seek(dataOffset)

      val arr = Arguments.createArray()
      val buf = ByteArray(samplesPerBar * 2)
      for (i in 0 until barCount) {
        val toRead = min(buf.size.toLong(), (dataOffset + dataSize) - raf.filePointer).toInt()
        if (toRead <= 0) break
        raf.readFully(buf, 0, toRead)
        var peak = 0.0
        var j = 0
        while (j + 1 < toRead) {
          val lo = buf[j].toInt() and 0xFF
          val hi = buf[j + 1].toInt()
          val sample = (hi shl 8) or lo
          val v = kotlin.math.abs(sample.toShort().toInt()).toDouble() / 32768.0
          if (v > peak) peak = v
          j += 2
        }
        arr.pushDouble(peak)
      }
      raf.close()
      promise.resolve(arr)
    } catch (e: Exception) {
      promise.reject("E_WAV", e.message)
    }
  }

  @ReactMethod
  fun getWavStats(filePath: String, promise: Promise) {
    val p = sanitizeFilePath(filePath)
    val file = File(p)
    if (!file.exists()) {
      promise.reject("E_WAV", "File non trovato")
      return
    }

    val info = parseWavInfo(file)
    if (info == null) {
      promise.reject("E_WAV", "WAV non valido")
      return
    }

    val stats = computeWavPeakRms(file, info)
    if (stats == null) {
      promise.reject("E_WAV", "Impossibile leggere stats WAV")
      return
    }

    val peak = stats.first
    val rms = stats.second
    val peakDb = if (peak > 0.0) 20.0 * (ln(peak) / ln(10.0)) else -120.0
    val rmsDb = if (rms > 0.0) 20.0 * (ln(rms) / ln(10.0)) else -120.0

    val res = Arguments.createMap().apply {
      putInt("sampleRateHz", info.sampleRateHz)
      putInt("channels", info.channels)
      putInt("bitDepth", info.bitDepth)
      putDouble("peak", peak)
      putDouble("rms", rms)
      putDouble("peakDb", peakDb)
      putDouble("rmsDb", rmsDb)
    }
    promise.resolve(res)
  }

  @ReactMethod
  fun startAudioPlayback(filePath: String, promise: Promise) {
    val p = sanitizeFilePath(filePath)
    stopAudioPlaybackInternal()
    try {
      val mp = MediaPlayer()
      mp.setDataSource(p)
      mp.prepare()
      mp.setVolume(audioPlaybackVolume, audioPlaybackVolume)

      mp.setOnCompletionListener {
        val duration = try {
          it.duration.toDouble()
        } catch (_: Exception) {
          0.0
        }

        stopAudioPlaybackInternal()

        val payload = Arguments.createMap().apply {
          putDouble("durationMs", duration)
          putDouble("positionMs", 0.0)
        }
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onAudioPlaybackEnded", payload)
      }

      mp.start()
      mediaPlayer = mp

      val handler = Handler(Looper.getMainLooper())
      playbackHandler = handler
      val ticker = object : Runnable {
        override fun run() {
          val player = mediaPlayer ?: return
          val payload = Arguments.createMap().apply {
            putString("state", if (player.isPlaying) "playing" else "paused")
            putDouble("positionMs", player.currentPosition.toDouble())
            putDouble("durationMs", player.duration.toDouble())
          }
          reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("mobileSensors:onAudioPlayback", payload)
          handler.postDelayed(this, 33)
        }
      }
      playbackTicker = ticker
      handler.post(ticker)

      val res = Arguments.createMap().apply {
        putDouble("durationMs", mp.duration.toDouble())
      }
      promise.resolve(res)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message)
    }
  }

  @ReactMethod
  fun pauseAudioPlayback(promise: Promise) {
    try {
      mediaPlayer?.pause()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message)
    }
  }

  @ReactMethod
  fun resumeAudioPlayback(promise: Promise) {
    try {
      mediaPlayer?.start()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message)
    }
  }

  @ReactMethod
  fun stopAudioPlayback(promise: Promise) {
    stopAudioPlaybackInternal()
    promise.resolve(null)
  }

  @ReactMethod
  fun seekAudioPlayback(positionMs: Int, promise: Promise) {
    try {
      mediaPlayer?.seekTo(max(0, positionMs))
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message)
    }
  }

  @ReactMethod
  fun setAudioPlaybackVolume(volume01: Double, promise: Promise) {
    val v = min(1.0, max(0.0, volume01)).toFloat()
    audioPlaybackVolume = v
    try {
      mediaPlayer?.setVolume(v, v)
    } catch (_: Exception) {
    }
    promise.resolve(null)
  }

  @ReactMethod
  fun startLocationUpdates(minTimeMs: Int, minDistanceM: Double, promise: Promise) {
    stopLocationUpdates()

    val anyProviderEnabled = try {
      locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
        locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    } catch (_: Exception) {
      false
    }
    if (!anyProviderEnabled) {
      promise.reject("E_LOCATION_DISABLED", "Location disabilitata")
      return
    }

    val provider = try {
      val criteria = Criteria().apply {
        accuracy = Criteria.ACCURACY_FINE
      }
      locationManager.getBestProvider(criteria, true)
    } catch (_: Exception) {
      null
    } ?: run {
      val gpsEnabled = try {
        locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)
      } catch (_: Exception) {
        false
      }
      val networkEnabled = try {
        locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
      } catch (_: Exception) {
        false
      }
      when {
        gpsEnabled -> LocationManager.GPS_PROVIDER
        networkEnabled -> LocationManager.NETWORK_PROVIDER
        else -> null
      }
    }

    if (provider == null) {
      promise.reject("E_LOCATION_DISABLED", "Nessun provider location disponibile")
      return
    }

    val listener = object : LocationListener {
      override fun onLocationChanged(location: Location) {
        val payload = Arguments.createMap().apply {
          putString("provider", location.provider)
          putDouble("latitude", location.latitude)
          putDouble("longitude", location.longitude)
          putDouble("accuracy", location.accuracy.toDouble())
          putDouble("altitude", location.altitude)
          putDouble("speed", location.speed.toDouble())
          putDouble("bearing", location.bearing.toDouble())
          putDouble("timestampMs", location.time.toDouble())
        }

        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onLocation", payload)
      }

      override fun onProviderEnabled(provider: String) {
        val payload = Arguments.createMap().apply {
          putString("code", "E_PROVIDER_ENABLED")
          putString("message", provider)
        }
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onLocationStatus", payload)
      }

      override fun onProviderDisabled(provider: String) {
        val payload = Arguments.createMap().apply {
          putString("code", "E_PROVIDER_DISABLED")
          putString("message", provider)
        }
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onLocationStatus", payload)
      }

      override fun onStatusChanged(provider: String, status: Int, extras: Bundle?) {
        val payload = Arguments.createMap().apply {
          putString("code", "E_PROVIDER_STATUS")
          putString("message", "$provider:$status")
        }
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("mobileSensors:onLocationStatus", payload)
      }
    }

    try {
      locationManager.requestLocationUpdates(
        provider,
        minTimeMs.toLong(),
        minDistanceM.toFloat(),
        listener,
        Looper.getMainLooper()
      )

      activeLocationProvider = provider
      locationListener = listener

      promise.resolve(null)
    } catch (se: SecurityException) {
      promise.reject("E_PERMISSION", "Permesso location mancante")
    } catch (e: Exception) {
      promise.reject("E_LOCATION", e.message)
    }
  }

  @ReactMethod
  fun stopLocationUpdates() {
    val l = locationListener ?: return
    try {
      locationManager.removeUpdates(l)
    } catch (_: Exception) {
    }
    locationListener = null
    activeLocationProvider = null
  }

  override fun onSensorChanged(event: SensorEvent) {
    val payload = Arguments.createMap().apply {
      putInt("type", event.sensor.type)
      putString("stringType", event.sensor.stringType)
      putString("name", event.sensor.name)
      putDouble("timestampNs", event.timestamp.toDouble())
      val values = Arguments.createArray()
      event.values.forEach { values.pushDouble(it.toDouble()) }
      putArray("values", values)
      putInt("accuracy", event.accuracy)
    }

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("mobileSensors:onSensor", payload)
  }

  override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {
    val payload = Arguments.createMap().apply {
      putInt("type", sensor.type)
      putString("stringType", sensor.stringType)
      putString("name", sensor.name)
      putInt("accuracy", accuracy)
    }

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("mobileSensors:onAccuracy", payload)
  }
}
