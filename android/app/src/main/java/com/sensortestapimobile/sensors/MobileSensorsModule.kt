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
import android.media.MediaRecorder
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.atomic.AtomicBoolean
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

  private val locationManager = reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private var locationListener: LocationListener? = null
  private var activeLocationProvider: String? = null

  override fun getName(): String = "MobileSensors"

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
