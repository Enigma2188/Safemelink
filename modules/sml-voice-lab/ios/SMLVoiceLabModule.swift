import ExpoModulesCore
import AVFoundation
import Speech
import UIKit
import UserNotifications

// The audio tap never bridges buffers or transcripts to JS.
private final class Feed {
  private let lock = NSLock()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var last = 0.0
  private var longest = 0.0
  private var until = 0.0
  func replace(_ next: SFSpeechAudioBufferRecognitionRequest?, deadline: Double) {
    lock.lock()
    let old = request
    request = next
    until = deadline
    lock.unlock()
    old?.endAudio()
  }
  func append(_ buffer: AVAudioPCMBuffer) {
    guard lock.try() else { return }
    defer { lock.unlock() }
    let now = ProcessInfo.processInfo.systemUptime
    guard let request, now < until else { return }
    if last > 0 { longest = max(longest, now - last) }
    last = now
    request.append(buffer)
  }
  func timing() -> (Double, Double) {
    lock.lock()
    defer { lock.unlock() }
    return (last, longest)
  }
}

private final class VoiceTrial {
  // Local timing probe. Never reserves a real alert or calls the delivery bridge.
  private var probeTask = UIBackgroundTaskIdentifier.invalid
  private var probe = "idle"
  private var probeStart = 0.0
  private var probeElapsed = 0
  private var probeToken = 0
  private func finishProbe(_ value: String) {
    guard probe == "waiting" else { return }
    probeElapsed = Int(max(0, wallNow - probeStart) * 1000)
    probe = value
    probeToken += 1
    let token = probeTask
    probeTask = .invalid
    if token != .invalid { UIApplication.shared.endBackgroundTask(token) }
  }
  private func startProbe() {
    probeToken += 1
    let token = probeToken
    probeStart = wallNow
    probe = "waiting"
    probeTask = UIApplication.shared.beginBackgroundTask(withName: "LocalTimingProbe") { [weak self] in
      guard let self, self.probeToken == token else { return }
      self.finishProbe("expired")
    }
    guard probeTask != .invalid else { finishProbe("unavailable"); return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
      guard let self, self.probeToken == token else { return }
      let elapsed = self.wallNow - self.probeStart
      let background = UIApplication.shared.applicationState == .background
      self.finishProbe(elapsed < 9.9 || elapsed > 12 ? "late" : (background ? "background" : "foreground"))
    }
  }
  var finished: ((String) -> Void)?
  var busy: Bool { engine != nil || paused }
  private var paused = false
  private var mayResume = false
  private var resumeAllowed = false
  private var resumeCount = 0
  private var processing = false
  private var initialBattery = -1
  private var lastBattery = -1
  private var plugged = false
  private var inputKind = "unknown"
  private var outputKind = "unknown"
  private var lowPower = false
  private var wallEnd = 0.0
  private var wallNow: Double { Date().timeIntervalSince1970 }
  private func battery() -> Int {
    let device = UIDevice.current
    let previous = device.isBatteryMonitoringEnabled
    device.isBatteryMonitoringEnabled = true
    let level = device.batteryLevel
    plugged = plugged || device.batteryState == .charging || device.batteryState == .full
    device.isBatteryMonitoringEnabled = previous
    return level < 0 ? -1 : Int((level * 100).rounded())
  }
  private func port(_ type: AVAudioSession.Port?) -> String {
    guard let type else { return "unknown" }
    switch type {
    case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: return "bluetooth"
    case .builtInMic, .builtInSpeaker, .builtInReceiver: return "iphone"
    case .headphones, .headsetMic: return "wired"
    default: return "other"
    }
  }
  private func notice(_ message: String) {
    guard finished != nil else { return }
    let body = UNMutableNotificationContent()
    body.title = "SafeMeLink"
    body.body = message
    body.sound = .default
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "sml-voice-status", content: body, trigger: nil), withCompletionHandler: nil)
  }
  private func clearNotice() {
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: ["sml-voice-status"])
    center.removeDeliveredNotifications(withIdentifiers: ["sml-voice-status"])
  }
  private var engine: AVAudioEngine?
  private var feed = Feed()
  private var recognizer: SFSpeechRecognizer?
  private var task: SFSpeechRecognitionTask?
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
  private var generation = 0
  private var session = 0
  private var phrase = ""
  private var state = "idle"
  private var start = 0.0, end = 0.0, deadline = 0.0, cycle = 0.0
  private var renewals = 0
  private var settling = false
  private var backgroundHit = false
  private var sawSpeech = false
  private var backgroundAudio = false
  private var waitingSince = 0.0
  private var backgroundSince: Double?
  private var ownsAudio = false
  private var tapped = false
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  private func normalize(_ s: String) -> String {
    s.precomposedStringWithCanonicalMapping.lowercased()
      .split { $0.isWhitespace || ".,!?;:…’'«»“”\"–—-".contains($0) }
      .joined(separator: " ")
  }
  func snapshot() -> [String: Any] {
    let (last, gap) = feed.timing()
    return ["probe":probe, "probeMs":probeElapsed, "inputKind":inputKind, "outputKind":outputKind, "batteryStart":initialBattery,
            "batteryEnd":lastBattery, "plugged":plugged, "lowPower":lowPower,
            "state": state, "seconds": Int(max(0, (engine == nil ? end : now) - start)),
            "cycles": renewals, "backgroundHit": backgroundHit,
            "sawSpeech": sawSpeech, "backgroundAudio": backgroundAudio,
            "lastAudio": Int(max(0, last - start)), "gapMs": Int(gap * 1000)]
  }
  func stop(_ reason: String) {
    if reason == "stopped" { finishProbe("cancelled") }
    guard busy else { return }
    if reason == "match" && finished == nil { startProbe() }
    let running = engine
    paused = false
    lastBattery = battery()
    if reason != "match" && reason != "stopped" {
      notice("Ascolto terminato. Apri l’app e verifica la protezione vocale.")
    } else if finished != nil { clearNotice() }
    session += 1
    generation += 1
    end = now
    state = reason
    phrase = ""
    timer?.invalidate()
    timer = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    if tapped { running?.inputNode.removeTap(onBus: 0) }
    tapped = false
    running?.stop()
    feed.replace(nil, deadline: 0)
    task?.cancel()
    task = nil
    recognizer = nil
    engine = nil
    if ownsAudio { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    ownsAudio = false
    phrase = ""
    let done = finished
    finished = nil
    done?(reason)
  }
  // Only an explicit opt-in and an iOS end signal permit one foreground restart.
  private func pauseForCall() {
    guard !paused, let running = engine else { return }
    guard mayResume, resumeCount < 1, !settling else { stop("interrupted"); return }
    paused = true
    waitingSince = now
    resumeAllowed = false
    generation += 1
    state = "paused"
    if tapped { running.inputNode.removeTap(onBus: 0); tapped = false }
    running.stop()
    feed.replace(nil, deadline: 0)
    task?.cancel()
    task = nil
    recognizer = nil
    ownsAudio = false
    notice("Microfono sospeso. Dopo la chiamata riapri SafeMeLink per verificare la ripresa.")
  }

  private func resumeIfPossible() {
    guard paused, resumeAllowed, UIApplication.shared.applicationState == .active else { return }
    let left = min(deadline - now, wallEnd - wallNow)
    guard left > 2 else { stop("expired"); return }
    let words = phrase
    let callback = finished
    finished = nil
    stop("stopped")
    finished = callback
    resumeCount += 1
    begin(words, 120, filter: processing, seconds: left, resume: false, restarting: true)
    if !busy, let failed = finished { finished = nil; failed("interrupted") }
  }

  func begin(_ words: String, _ minutes: Int, filter: Bool, seconds: Double? = nil,
             resume: Bool = false, restarting: Bool = false) {
    guard engine == nil else { return }
    finishProbe("cancelled")
    probe = "idle"
    probeElapsed = 0
    if !restarting { resumeCount = 0 }
    mayResume = resume
    processing = filter
    plugged = false
    lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    initialBattery = battery()
    lastBattery = -1
    inputKind = "unknown"
    outputKind = "unknown"
    feed = Feed()
    start = now
    end = start
    renewals = 0
    backgroundHit = false
    sawSpeech = false
    backgroundAudio = false
    backgroundSince = nil
    settling = false
    phrase = ""
    recognizer = nil
    state = "denied"
    let audio = AVAudioSession.sharedInstance()
    let target = normalize(words)
    guard UIApplication.shared.applicationState == .active,
          [2, 10, 30, 60, 120].contains(minutes), target.count >= 2,
          (1...5).contains(target.split(separator: " ").count),
          target.split(separator: " ").allSatisfy({ $0.count >= 2 }),
          audio.recordPermission == .granted, SFSpeechRecognizer.authorizationStatus() == .authorized else { return }
    state = "unsupported"
    guard let local = SFSpeechRecognizer(locale: Locale(identifier: "it-IT")),
          local.supportsOnDeviceRecognition, local.isAvailable else { return }
    recognizer = local
    phrase = target
    session += 1
    let token = session
    let budget = min(seconds ?? Double(minutes * 60), Double(minutes * 60))
    guard budget.isFinite, budget > 0 else { state = "expired"; return }
    deadline = start + budget
    wallEnd = wallNow + budget
    let running = AVAudioEngine()
    engine = running
    do {
      try audio.setCategory(.playAndRecord, mode: .measurement, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
      try audio.setActive(true)
      ownsAudio = true
      let input = running.inputNode
      if filter { try input.setVoiceProcessingEnabled(true) }
      let format = input.outputFormat(forBus: 0)
      guard format.channelCount > 0, format.sampleRate > 0 else { stop("audio"); return }
      let sink = feed
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in sink.append(buffer) }
      tapped = true
      running.prepare()
      try running.start()
      inputKind = port(audio.currentRoute.inputs.first?.portType)
      outputKind = port(audio.currentRoute.outputs.first?.portType)
    } catch { stop("audio"); return }
    let center = NotificationCenter.default
    for name in [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification,
                 AVAudioSession.routeChangeNotification, UIApplication.willTerminateNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
        guard let self, self.session == token else { return }
        if name == AVAudioSession.interruptionNotification {
          let raw = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
          if raw == AVAudioSession.InterruptionType.began.rawValue { self.pauseForCall(); return }
          if raw == AVAudioSession.InterruptionType.ended.rawValue {
            guard self.paused else { return }
            let flags = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? NSNumber)?.uintValue ?? 0
            guard AVAudioSession.InterruptionOptions(rawValue: flags).contains(.shouldResume) else {
              self.stop("interrupted"); return
            }
            self.resumeAllowed = true
            self.resumeIfPossible()
            return
          }
        }
        if name == AVAudioSession.routeChangeNotification && self.paused { return }
        if name == AVAudioSession.routeChangeNotification,
           (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue == AVAudioSession.RouteChangeReason.categoryChange.rawValue { return }
        self.stop("interrupted")
      })
    }
    observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification,
      object: nil, queue: .main) { [weak self] _ in
        guard let self, self.session == token else { return }
        self.backgroundSince = self.now
      })
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification,
      object: nil, queue: .main) { [weak self] _ in
        guard let self, self.session == token else { return }
        self.resumeIfPossible()
      })
    state = "starting"
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      guard let self, self.session == token else { return }
      if self.now >= self.deadline || self.wallNow >= self.wallEnd { self.stop("expired"); return }
      if self.paused {
        if UIApplication.shared.applicationState == .active && !self.resumeAllowed && self.now - self.waitingSince > 5 {
          self.stop("interrupted")
        } else { self.resumeIfPossible() }
        return
      }
      let last = self.feed.timing().0
      if self.settling {
        if self.now - self.waitingSince > 3 { self.stop("unconfirmed") }
        return
      }
      if let entered = self.backgroundSince, last > entered, UIApplication.shared.applicationState == .background {
        self.backgroundAudio = true
      }
      if self.engine?.isRunning != true || self.now - max(last, self.start) > 4 { self.stop("lost"); return }
      if last > 0 {
        if self.state != "running" && self.finished != nil { self.clearNotice() }
        self.state = "running"
      }
      if !self.settling && self.now - self.cycle >= 50 { self.rotate() }
    }
    rotate()
  }
  private func rotate() {
    guard let recognizer, recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { stop("unsupported"); return }
    guard now < deadline else { stop("expired"); return }
    generation += 1
    let id = generation
    if task != nil { renewals += 1 }
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = true
    req.contextualStrings = [phrase]
    req.taskHint = .confirmation
    settling = false
    cycle = now
    feed.replace(req, deadline: deadline)
    task?.cancel()
    task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, self.generation == id, self.engine != nil else { return }
        if self.now >= self.deadline || self.wallNow >= self.wallEnd { self.stop("expired"); return }
        if let result {
          let words = self.normalize(result.bestTranscription.formattedString)
          if !words.isEmpty { self.sawSpeech = true }
          let exact = words == self.phrase
          // Don't interpret duration metadata alone as a final match.
          // Ask for the final transcription and bound the wait.
          if exact && !result.isFinal && !self.settling {
            self.settling = true
            self.state = "confirming"
            self.waitingSince = self.now
            self.feed.replace(nil, deadline: 0)
          }
          if result.isFinal && exact && error == nil {
            self.backgroundHit = UIApplication.shared.applicationState == .background
            self.stop("match")
            return
          }
        }
        if error != nil { self.stop("speech"); return }
        if result?.isFinal == true {
          if self.now - self.cycle < 1 && !self.settling { self.stop("speech"); return }
          self.rotate()
        }
      }
    }
  }
}

public final class SMLVoiceLabModule: Module {
  private let trial = VoiceTrial()
  private let armed = VoiceTrial()
  private let bridge = VoiceBridge()
  private let messages = TrustedMessage()
  public func definition() -> ModuleDefinition {
    Name("SMLVoiceLab")
    AsyncFunction("trustedMessage") { (number: String, body: String, promise: Promise) in
      self.messages.open(number, body, promise)
    }.runOnQueue(.main)
    AsyncFunction("begin") { (words: String, minutes: Int, filter: Bool) -> [String: Any] in
      if self.armed.busy { return ["state":"interrupted","seconds":0,"lastAudio":0,"gapMs":0,"cycles":0] }
      self.trial.begin(words, minutes, filter: filter)
      return self.trial.snapshot()
    }.runOnQueue(.main)
    AsyncFunction("read") { () -> [String: Any] in self.trial.snapshot() }.runOnQueue(.main)
    AsyncFunction("stop") { () -> [String: Any] in
      self.trial.stop("stopped")
      return self.trial.snapshot()
    }.runOnQueue(.main)
    AsyncFunction("loadWord") { (owner: String) -> String in PhraseStore.access(owner, nil) }
    AsyncFunction("saveWord") { (owner: String, value: String) -> String in PhraseStore.access(owner, value) }
    AsyncFunction("listen") { (id: String, words: String, filter: Bool, until: Double, resume: Bool, promise: Promise) in
      guard !self.trial.busy, !self.armed.busy, self.bridge.reserve(id) else {
        promise.resolve("busy")
        return
      }
      let channel = self.bridge
      self.armed.finished = { reason in channel.result(id, reason, promise) }
      let remaining = until / 1000 - Date().timeIntervalSince1970
      self.armed.begin(words, 120, filter: filter, seconds: remaining, resume: resume)
      if !self.armed.busy, let failed = self.armed.finished {
        self.armed.finished = nil
        failed("failed")
      }
    }.runOnQueue(.main)
    AsyncFunction("monitor") { (id: String) -> [String: Any] in
      guard self.bridge.owns(id) else { return ["state":"stopped"] }
      return self.armed.snapshot()
    }.runOnQueue(.main)
    AsyncFunction("listening") { (id: String) -> Bool in
      self.bridge.owns(id) && (self.armed.snapshot()["state"] as? String) == "running"
    }.runOnQueue(.main)
    AsyncFunction("disarm") { (id: String) in
      if self.bridge.owns(id) {
        self.armed.stop("stopped")
        self.bridge.release(id)
      }
    }.runOnQueue(.main)
    AsyncFunction("claim") { (id: String) -> Bool in self.bridge.accept(id) }.runOnQueue(.main)
    AsyncFunction("wakeCountdown") { (id: String, promise: Promise) in
      let channel = self.bridge
      DispatchQueue.main.asyncAfter(deadline: .now() + 10) { promise.resolve(channel.owns(id)) }
    }.runOnQueue(.main)
    let protected = armed
    let channel = bridge
    let active = trial
    OnDestroy {
      DispatchQueue.main.async { active.stop("stopped"); protected.stop("stopped"); channel.close() }
    }
  }
}
