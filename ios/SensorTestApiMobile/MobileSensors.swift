import CoreMotion
import CoreLocation
import AVFoundation
import React

@objc(MobileSensors)
final class MobileSensors: RCTEventEmitter, CLLocationManagerDelegate {
  private let motionManager = CMMotionManager()
  private let pedometer = CMPedometer()
  private let altimeter = CMAltimeter()
  private let activityManager = CMMotionActivityManager()

  private let locationManager = CLLocationManager()
  private var isLocationActive = false

  private var audioRecorder: AVAudioRecorder?
  private var micTimer: Timer?
  private var isMicrophoneActive = false

  override static func requiresMainQueueSetup() -> Bool {
    false
  }

  override func supportedEvents() -> [String] {
    [
      "mobileSensors:onPedometer",
      "mobileSensors:onAltimeter",
      "mobileSensors:onActivity",
      "mobileSensors:onLocation",
      "mobileSensors:onMicrophoneLevel",
      "mobileSensors:onError",
    ]
  }

  @objc(startLocation)
  func startLocation() {
    guard CLLocationManager.locationServicesEnabled() else {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_LOCATION_DISABLED", "message": "Location disabilitata"]
      )
      return
    }

    locationManager.delegate = self
    locationManager.desiredAccuracy = kCLLocationAccuracyBest
    locationManager.distanceFilter = kCLDistanceFilterNone

    let status: CLAuthorizationStatus
    if #available(iOS 14.0, *) {
      status = locationManager.authorizationStatus
    } else {
      status = CLLocationManager.authorizationStatus()
    }

    if status == .notDetermined {
      locationManager.requestWhenInUseAuthorization()
    }

    isLocationActive = true
    locationManager.startUpdatingLocation()
  }

  @objc(stopLocation)
  func stopLocation() {
    isLocationActive = false
    locationManager.stopUpdatingLocation()
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard isLocationActive else { return }
    guard let last = locations.last else { return }

    sendEvent(
      withName: "mobileSensors:onLocation",
      body: [
        "provider": "corelocation",
        "latitude": last.coordinate.latitude,
        "longitude": last.coordinate.longitude,
        "accuracy": last.horizontalAccuracy,
        "altitude": last.altitude,
        "speed": last.speed,
        "bearing": last.course,
        "timestampMs": last.timestamp.timeIntervalSince1970 * 1000,
      ]
    )
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    guard isLocationActive else { return }
    sendEvent(
      withName: "mobileSensors:onError",
      body: ["code": "E_LOCATION", "message": error.localizedDescription]
    )
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    guard isLocationActive else { return }

    let status = manager.authorizationStatus
    if status == .denied || status == .restricted {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_PERMISSION", "message": "Permesso location negato"]
      )
    }
  }

  func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
    guard isLocationActive else { return }
    if status == .denied || status == .restricted {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_PERMISSION", "message": "Permesso location negato"]
      )
    }
  }



  @objc(startPedometer)
  func startPedometer() {
    guard CMPedometer.isStepCountingAvailable() else {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_UNAVAILABLE", "message": "Pedometer non disponibile"]
      )
      return
    }

    pedometer.startUpdates(from: Date()) { [weak self] data, error in
      if let error = error {
        self?.sendEvent(
          withName: "mobileSensors:onError",
          body: ["code": "E_PEDOMETER", "message": error.localizedDescription]
        )
        return
      }
      guard let d = data else { return }
      self?.sendEvent(
        withName: "mobileSensors:onPedometer",
        body: [
          "steps": d.numberOfSteps.doubleValue,
          "distance": d.distance?.doubleValue ?? 0,
          "floorsAscended": d.floorsAscended?.doubleValue ?? 0,
          "floorsDescended": d.floorsDescended?.doubleValue ?? 0,
        ]
      )
    }
  }

  @objc(stopPedometer)
  func stopPedometer() {
    pedometer.stopUpdates()
  }

  @objc(startAltimeter)
  func startAltimeter() {
    guard CMAltimeter.isRelativeAltitudeAvailable() else {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_UNAVAILABLE", "message": "Altimeter non disponibile"]
      )
      return
    }

    altimeter.startRelativeAltitudeUpdates(to: .main) { [weak self] data, error in
      if let error = error {
        self?.sendEvent(
          withName: "mobileSensors:onError",
          body: ["code": "E_ALTIMETER", "message": error.localizedDescription]
        )
        return
      }
      guard let d = data else { return }
      self?.sendEvent(
        withName: "mobileSensors:onAltimeter",
        body: [
          "relativeAltitude": d.relativeAltitude.doubleValue,
          "pressure": d.pressure.doubleValue,
        ]
      )
    }
  }

  @objc(stopAltimeter)
  func stopAltimeter() {
    altimeter.stopRelativeAltitudeUpdates()
  }

  @objc(startActivity)
  func startActivity() {
    guard CMMotionActivityManager.isActivityAvailable() else {
      sendEvent(
        withName: "mobileSensors:onError",
        body: ["code": "E_UNAVAILABLE", "message": "Motion activity non disponibile"]
      )
      return
    }

    activityManager.startActivityUpdates(to: .main) { [weak self] activity in
      guard let a = activity else { return }
      self?.sendEvent(
        withName: "mobileSensors:onActivity",
        body: [
          "stationary": a.stationary,
          "walking": a.walking,
          "running": a.running,
          "automotive": a.automotive,
          "cycling": a.cycling,
          "unknown": a.unknown,
          "confidence": a.confidence.rawValue,
        ]
      )
    }
  }

  @objc(stopActivity)
  func stopActivity() {
    activityManager.stopActivityUpdates()
  }

  @objc(startMicrophone:)
  func startMicrophone(_ sampleRateHz: NSNumber) {
    if isMicrophoneActive { return }

    let rate = sampleRateHz.doubleValue > 0 ? sampleRateHz.doubleValue : 16000

    AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
      DispatchQueue.main.async {
        guard let self else { return }
        if !granted {
          self.sendEvent(
            withName: "mobileSensors:onError",
            body: ["code": "E_PERMISSION", "message": "Permesso microfono negato"]
          )
          return
        }

        do {
          let session = AVAudioSession.sharedInstance()
          try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetooth])
          try session.setActive(true, options: [])

          let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("mic.m4a")
          let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: rate,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.low.rawValue,
          ]

          let recorder = try AVAudioRecorder(url: url, settings: settings)
          recorder.isMeteringEnabled = true
          recorder.prepareToRecord()
          recorder.record()

          self.audioRecorder = recorder
          self.isMicrophoneActive = true

          self.micTimer?.invalidate()
          self.micTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
            guard let self else { return }
            guard self.isMicrophoneActive, let r = self.audioRecorder else { return }
            r.updateMeters()

            let avg = Double(r.averagePower(forChannel: 0))
            let peak = Double(r.peakPower(forChannel: 0))
            let clamped = max(-60.0, min(0.0, avg))
            let normalized = (clamped + 60.0) / 60.0

            self.sendEvent(
              withName: "mobileSensors:onMicrophoneLevel",
              body: [
                "db": avg,
                "normalized": normalized,
                "timestampMs": Date().timeIntervalSince1970 * 1000,
                "peakDb": peak,
              ]
            )
          }
        } catch {
          self.sendEvent(
            withName: "mobileSensors:onError",
            body: ["code": "E_MIC", "message": error.localizedDescription]
          )
        }
      }
    }
  }

  @objc(stopMicrophone)
  func stopMicrophone() {
    isMicrophoneActive = false
    micTimer?.invalidate()
    micTimer = nil

    audioRecorder?.stop()
    audioRecorder = nil

    do {
      try AVAudioSession.sharedInstance().setActive(false, options: [])
    } catch {
    }
  }
}
