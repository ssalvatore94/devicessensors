import CoreMotion
import CoreLocation
import AVFoundation
import React

@objc(MobileSensors)
final class MobileSensors: RCTEventEmitter, CLLocationManagerDelegate, AVAudioPlayerDelegate {
  private let motionManager = CMMotionManager()
  private let pedometer = CMPedometer()
  private let altimeter = CMAltimeter()
  private let activityManager = CMMotionActivityManager()

  private let locationManager = CLLocationManager()
  private var isLocationActive = false

  private var audioRecorder: AVAudioRecorder?
  private var micTimer: Timer?
  private var isMicrophoneActive = false

  private var isAudioRecordingActive = false
  private var activeRecordingURL: URL?
  private var recordingStartTime: TimeInterval?

  private var audioPlayer: AVAudioPlayer?
  private var playbackTimer: Timer?
  private var isAudioPlaybackActive = false
  private var audioPlaybackVolume: Float = 1.0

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
      "mobileSensors:onAudioPlayback",
      "mobileSensors:onAudioPlaybackEnded",
      "mobileSensors:onError",
    ]
  }

  override func invalidate() {
    super.invalidate()
    stopAudioPlaybackInternal()
    stopAudioRecordingInternal()
    deleteAllRecordingsInternal()
  }

  private func recordingsDirectoryURL() throws -> URL {
    let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("recordings", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir
  }

  private func sanitizeFileURL(_ input: String) -> URL {
    if input.hasPrefix("file://"), let u = URL(string: input) {
      return u
    }
    return URL(fileURLWithPath: input)
  }

  private func readUInt16LE(_ data: Data, _ offset: Int) -> Int {
    guard offset + 2 <= data.count else { return 0 }
    return Int(UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8))
  }

  private func readUInt32LE(_ data: Data, _ offset: Int) -> Int {
    guard offset + 4 <= data.count else { return 0 }
    return Int(
      UInt32(data[offset]) |
        (UInt32(data[offset + 1]) << 8) |
        (UInt32(data[offset + 2]) << 16) |
        (UInt32(data[offset + 3]) << 24)
    )
  }

  private func parseWavInfo(_ data: Data) -> (sampleRateHz: Int, channels: Int, bitDepth: Int, dataOffset: Int, dataSize: Int)? {
    if data.count < 12 { return nil }

    var sampleRateHz = 0
    var channels = 1
    var bitDepth = 16

    var idx = 12
    var dataOffset: Int?
    var dataSize: Int?

    while idx + 8 <= data.count {
      let chunkId = String(bytes: data[idx..<idx + 4], encoding: .ascii) ?? ""
      let size = readUInt32LE(data, idx + 4)
      idx += 8

      if chunkId == "fmt ", idx + 16 <= data.count {
        channels = readUInt16LE(data, idx + 2)
        sampleRateHz = readUInt32LE(data, idx + 4)
        bitDepth = readUInt16LE(data, idx + 14)
      }

      if chunkId == "data" {
        dataOffset = idx
        dataSize = size
        break
      }

      let padded = size + (size % 2)
      idx += padded
    }

    guard let dataOffset, let dataSize else { return nil }
    return (sampleRateHz: sampleRateHz, channels: channels, bitDepth: bitDepth, dataOffset: dataOffset, dataSize: dataSize)
  }

  private func computeWavStats(_ data: Data) -> (sampleRateHz: Int, channels: Int, bitDepth: Int, peak: Double, rms: Double)? {
    guard let info = parseWavInfo(data) else { return nil }
    let end = min(data.count, info.dataOffset + info.dataSize)
    if end <= info.dataOffset { return nil }
    if info.bitDepth != 16 { return (info.sampleRateHz, info.channels, info.bitDepth, 0, 0) }

    var peak = 0.0
    var sumSquares = 0.0
    var count = 0

    var i = info.dataOffset
    while i + 1 < end {
      let lo = UInt16(data[i])
      let hi = UInt16(data[i + 1]) << 8
      let sample = Int16(bitPattern: lo | hi)
      let v = Double(sample) / 32768.0
      let a = abs(v)
      if a > peak { peak = a }
      sumSquares += v * v
      count += 1
      i += 2
    }

    let rms = count > 0 ? sqrt(sumSquares / Double(count)) : 0
    return (info.sampleRateHz, info.channels, info.bitDepth, peak, rms)
  }

  private func normalizeWavFileIfNeeded(fileURL: URL, targetPeak: Double = 0.9, maxGain: Double = 4.0) -> (peakBefore: Double, peakAfter: Double, gainApplied: Double, sampleRateHz: Int, channels: Int, bitDepth: Int)? {
    guard let data = try? Data(contentsOf: fileURL) else { return nil }
    guard let info = parseWavInfo(data) else { return nil }
    let end = min(data.count, info.dataOffset + info.dataSize)
    if end <= info.dataOffset { return nil }
    if info.bitDepth != 16 { return (0, 0, 1.0, info.sampleRateHz, info.channels, info.bitDepth) }

    guard let stats = computeWavStats(data) else { return nil }
    let peakBefore = stats.peak
    if peakBefore <= 0.000_001 { return (peakBefore, peakBefore, 1.0, info.sampleRateHz, info.channels, info.bitDepth) }

    let desiredGain = targetPeak / peakBefore
    let gain = min(maxGain, max(1.0, desiredGain))
    if gain < 1.05 { return (peakBefore, peakBefore, 1.0, info.sampleRateHz, info.channels, info.bitDepth) }

    var mutable = data
    mutable.withUnsafeMutableBytes { rawBuf in
      let bytes = rawBuf.bindMemory(to: UInt8.self)
      var i = info.dataOffset
      while i + 1 < end {
        let lo = UInt16(bytes[i])
        let hi = UInt16(bytes[i + 1]) << 8
        let sample = Int16(bitPattern: lo | hi)
        let scaled = Int(Double(sample) * gain)
        let clipped = max(-32768, min(32767, scaled))
        let u = UInt16(bitPattern: Int16(clipped))
        bytes[i] = UInt8(u & 0xFF)
        bytes[i + 1] = UInt8((u >> 8) & 0xFF)
        i += 2
      }
    }

    do {
      try mutable.write(to: fileURL, options: .atomic)
    } catch {
      return (peakBefore, peakBefore, 1.0, info.sampleRateHz, info.channels, info.bitDepth)
    }

    guard let afterData = try? Data(contentsOf: fileURL), let afterStats = computeWavStats(afterData) else {
      return (peakBefore, peakBefore, 1.0, info.sampleRateHz, info.channels, info.bitDepth)
    }
    return (peakBefore, afterStats.peak, gain, afterStats.sampleRateHz, afterStats.channels, afterStats.bitDepth)
  }

  private func makeRecordingFileURL() throws -> URL {
    let dir = try recordingsDirectoryURL()
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "ddMMyyyy_HHmmss"
    let name = "recording_\(formatter.string(from: Date())).wav"
    return dir.appendingPathComponent(name)
  }

  private func ensureAudioSessionActive(sampleRateHz: Double?, forPlayback: Bool) throws {
    let session = AVAudioSession.sharedInstance()
    if forPlayback {
      try session.setCategory(.playback, mode: .default, options: [])
    } else {
      try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
    }
    if let sampleRateHz {
      try? session.setPreferredSampleRate(sampleRateHz)
    }
    if !forPlayback, session.isInputGainSettable {
      try? session.setInputGain(1.0)
    }
    try session.setActive(true, options: [])
  }

  private func stopAudioRecordingInternal() {
    guard isAudioRecordingActive else { return }
    isAudioRecordingActive = false
    recordingStartTime = nil
    activeRecordingURL = nil
    audioRecorder?.stop()
  }

  private func stopAudioPlaybackInternal() {
    isAudioPlaybackActive = false
    playbackTimer?.invalidate()
    playbackTimer = nil
    audioPlayer?.stop()
    audioPlayer = nil
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    let durationMs = player.duration * 1000
    stopAudioPlaybackInternal()
    sendEvent(withName: "mobileSensors:onAudioPlaybackEnded", body: ["durationMs": durationMs, "positionMs": 0])
  }

  private func deleteAllRecordingsInternal() {
    let dir: URL
    do {
      dir = try recordingsDirectoryURL()
    } catch {
      return
    }
    let urls = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
    urls.forEach { try? FileManager.default.removeItem(at: $0) }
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
          try self.ensureAudioSessionActive(sampleRateHz: rate, forPlayback: false)

          let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("mic.wav")
          let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatLinearPCM),
            AVSampleRateKey: rate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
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
    if isAudioRecordingActive { return }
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

  @objc(getRecordingsDirectory:rejecter:)
  func getRecordingsDirectory(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    do {
      let dir = try recordingsDirectoryURL()
      resolve(dir.path)
    } catch {
      reject("E_RECORDINGS_DIR", error.localizedDescription, error)
    }
  }

  @objc(startAudioRecording:resolver:rejecter:)
  func startAudioRecording(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    if isAudioRecordingActive {
      reject("E_RECORDING_ACTIVE", "Registrazione già attiva", nil)
      return
    }

    let rateAny = options["sampleRateHz"]
    let rate = (rateAny as? NSNumber)?.doubleValue ?? 44100

    AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
      DispatchQueue.main.async {
        guard let self else { return }
        if !granted {
          reject("E_PERMISSION", "Permesso microfono negato", nil)
          return
        }

        do {
          try self.ensureAudioSessionActive(sampleRateHz: rate, forPlayback: false)
          let url = try self.makeRecordingFileURL()
          let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatLinearPCM),
            AVSampleRateKey: rate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
          ]

          let recorder = try AVAudioRecorder(url: url, settings: settings)
          recorder.isMeteringEnabled = true
          recorder.prepareToRecord()
          recorder.record()

          self.audioRecorder = recorder
          self.isMicrophoneActive = true
          self.isAudioRecordingActive = true
          self.activeRecordingURL = url
          self.recordingStartTime = Date().timeIntervalSince1970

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

          resolve(["filePath": url.path])
        } catch {
          reject("E_RECORD", error.localizedDescription, error)
        }
      }
    }
  }

  @objc(stopAudioRecording:rejecter:)
  func stopAudioRecording(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    guard isAudioRecordingActive, let url = activeRecordingURL else {
      reject("E_NOT_RECORDING", "Nessuna registrazione attiva", nil)
      return
    }

    let start = recordingStartTime
    stopAudioRecordingInternal()

    micTimer?.invalidate()
    micTimer = nil
    isMicrophoneActive = false
    audioRecorder = nil

    do {
      try AVAudioSession.sharedInstance().setActive(false, options: [])
    } catch {
    }

    let durationMs: Double
    if let start {
      durationMs = max(0, (Date().timeIntervalSince1970 - start) * 1000)
    } else {
      durationMs = 0
    }

    var payload: [String: Any] = ["filePath": url.path, "durationMs": durationMs]
    if let norm = normalizeWavFileIfNeeded(fileURL: url) {
      payload["gainApplied"] = norm.gainApplied
      payload["peakBefore"] = norm.peakBefore
      payload["peakAfter"] = norm.peakAfter
      payload["sampleRateHz"] = norm.sampleRateHz
      payload["channels"] = norm.channels
      payload["bitDepth"] = norm.bitDepth
    } else if let data = try? Data(contentsOf: url), let stats = computeWavStats(data) {
      payload["peakAfter"] = stats.peak
      payload["sampleRateHz"] = stats.sampleRateHz
      payload["channels"] = stats.channels
      payload["bitDepth"] = stats.bitDepth
    }

    resolve(payload)
  }

  @objc(deleteRecording:resolver:rejecter:)
  func deleteRecording(
    _ filePath: String,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    do {
      let url = sanitizeFileURL(filePath)
      try FileManager.default.removeItem(at: url)
      resolve(nil)
    } catch {
      reject("E_DELETE", error.localizedDescription, error)
    }
  }

  @objc(deleteAllRecordings:rejecter:)
  func deleteAllRecordings(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    deleteAllRecordingsInternal()
    resolve(nil)
  }

  @objc(getWavWaveform:bars:resolver:rejecter:)
  func getWavWaveform(
    _ filePath: String,
    bars: NSNumber,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    let url = sanitizeFileURL(filePath)
    let barCount = max(1, bars.intValue)

    do {
      let data = try Data(contentsOf: url)
      if data.count < 44 {
        reject("E_WAV", "File WAV non valido", nil)
        return
      }

      var idx = 12
      var dataOffset: Int?
      var dataSize: Int?
      while idx + 8 <= data.count {
        let chunkId = String(bytes: data[idx..<idx + 4], encoding: .ascii) ?? ""
        let size = Int(UInt32(littleEndian: data[idx + 4..<idx + 8].withUnsafeBytes { $0.load(as: UInt32.self) }))
        idx += 8
        if chunkId == "data" {
          dataOffset = idx
          dataSize = size
          break
        }
        idx += size
      }

      guard let start = dataOffset, let size = dataSize else {
        reject("E_WAV", "Chunk data non trovato", nil)
        return
      }

      let end = min(data.count, start + size)
      if end <= start { resolve([]); return }

      let pcm = data[start..<end]
      let sampleCount = pcm.count / 2
      if sampleCount <= 0 { resolve([]); return }

      let samplesPerBar = max(1, sampleCount / barCount)
      var result = Array(repeating: 0.0, count: barCount)

      pcm.withUnsafeBytes { rawBuf in
        let ptr = rawBuf.bindMemory(to: Int16.self)
        for i in 0..<barCount {
          let startIdx = i * samplesPerBar
          if startIdx >= sampleCount { break }
          let endIdx = min(sampleCount, startIdx + samplesPerBar)
          var peak = 0.0
          for sIdx in startIdx..<endIdx {
            let v = Double(abs(ptr[sIdx])) / 32768.0
            if v > peak { peak = v }
          }
          result[i] = peak
        }
      }

      resolve(result)
    } catch {
      reject("E_WAV", error.localizedDescription, error)
    }
  }

  @objc(getWavStats:resolver:rejecter:)
  func getWavStats(
    _ filePath: String,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    let url = sanitizeFileURL(filePath)
    guard let data = try? Data(contentsOf: url), let stats = computeWavStats(data) else {
      reject("E_WAV", "Impossibile leggere stats WAV", nil)
      return
    }

    let peakDb = stats.peak > 0 ? (20.0 * log10(stats.peak)) : -120.0
    let rmsDb = stats.rms > 0 ? (20.0 * log10(stats.rms)) : -120.0

    resolve([
      "sampleRateHz": stats.sampleRateHz,
      "channels": stats.channels,
      "bitDepth": stats.bitDepth,
      "peak": stats.peak,
      "rms": stats.rms,
      "peakDb": peakDb,
      "rmsDb": rmsDb,
    ])
  }

  @objc(startAudioPlayback:resolver:rejecter:)
  func startAudioPlayback(
    _ filePath: String,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    do {
      let url = sanitizeFileURL(filePath)
      stopAudioPlaybackInternal()

      try ensureAudioSessionActive(sampleRateHz: nil, forPlayback: true)

      let player = try AVAudioPlayer(contentsOf: url)
      player.delegate = self
      player.volume = audioPlaybackVolume
      player.prepareToPlay()
      player.play()

      audioPlayer = player
      isAudioPlaybackActive = true

      playbackTimer?.invalidate()
      playbackTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
        guard let self else { return }
        guard self.isAudioPlaybackActive, let p = self.audioPlayer else { return }
        let payload: [String: Any] = [
          "state": p.isPlaying ? "playing" : "paused",
          "positionMs": p.currentTime * 1000,
          "durationMs": p.duration * 1000,
        ]
        self.sendEvent(withName: "mobileSensors:onAudioPlayback", body: payload)
      }

      resolve(["durationMs": player.duration * 1000])
    } catch {
      reject("E_PLAY", error.localizedDescription, error)
    }
  }

  @objc(pauseAudioPlayback:rejecter:)
  func pauseAudioPlayback(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    audioPlayer?.pause()
    resolve(nil)
  }

  @objc(resumeAudioPlayback:rejecter:)
  func resumeAudioPlayback(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    audioPlayer?.play()
    resolve(nil)
  }

  @objc(stopAudioPlayback:rejecter:)
  func stopAudioPlayback(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    stopAudioPlaybackInternal()
    resolve(nil)
  }

  @objc(seekAudioPlayback:resolver:rejecter:)
  func seekAudioPlayback(
    _ positionMs: NSNumber,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    guard let p = audioPlayer else {
      resolve(nil)
      return
    }
    let t = max(0, min(p.duration, positionMs.doubleValue / 1000.0))
    p.currentTime = t
    resolve(nil)
  }

  @objc(setAudioPlaybackVolume:resolver:rejecter:)
  func setAudioPlaybackVolume(
    _ volume01: NSNumber,
    resolver resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    let v = max(0.0, min(1.0, volume01.floatValue))
    audioPlaybackVolume = v
    audioPlayer?.volume = v
    resolve(nil)
  }
}
