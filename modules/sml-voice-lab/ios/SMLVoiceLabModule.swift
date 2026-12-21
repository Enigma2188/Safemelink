import ExpoModulesCore
import AVFoundation
import Speech
import UIKit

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
    return ["state": state, "seconds": Int(max(0, (engine == nil ? end : now) - start)),
            "cycles": renewals, "backgroundHit": backgroundHit,
            "sawSpeech": sawSpeech, "backgroundAudio": backgroundAudio,
            "lastAudio": Int(max(0, last - start)), "gapMs": Int(gap * 1000)]
  }
  func stop(_ reason: String) {
    guard let running = engine else { return }
    session += 1
    generation += 1
    end = now
    state = reason
    phrase = ""
    timer?.invalidate()
    timer = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    if tapped { running.inputNode.removeTap(onBus: 0) }
    tapped = false
    running.stop()
    feed.replace(nil, deadline: 0)
    task?.cancel()
    task = nil
    recognizer = nil
    engine = nil
    if ownsAudio { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    ownsAudio = false
  }
  func begin(_ words: String, _ minutes: Int) {
    guard engine == nil else { return }
    feed = Feed()
    start = now
    end = start
    renewals = 0
    backgroundHit = false
    sawSpeech = false
    backgroundAudio = false
    backgroundSince = nil
    settling = false
    state = "denied"
    let audio = AVAudioSession.sharedInstance()
    let target = normalize(words)
    guard UIApplication.shared.applicationState == .active,
          [2, 10, 30, 60, 120].contains(minutes), target.count >= 8,
          (2...5).contains(target.split(separator: " ").count),
          audio.recordPermission == .granted, SFSpeechRecognizer.authorizationStatus() == .authorized else { return }
    state = "unsupported"
    guard let local = SFSpeechRecognizer(locale: Locale(identifier: "it-IT")),
          local.supportsOnDeviceRecognition, local.isAvailable else { return }
    recognizer = local
    phrase = target
    session += 1
    let token = session
    deadline = start + Double(minutes * 60)
    let running = AVAudioEngine()
    engine = running
    do {
      try audio.setCategory(.playAndRecord, mode: .measurement, options: [.mixWithOthers, .defaultToSpeaker])
      try audio.setActive(true)
      ownsAudio = true
      let input = running.inputNode
      let format = input.outputFormat(forBus: 0)
      guard format.channelCount > 0, format.sampleRate > 0 else { stop("audio"); return }
      let sink = feed
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in sink.append(buffer) }
      tapped = true
      running.prepare()
      try running.start()
    } catch { stop("audio"); return }
    let center = NotificationCenter.default
    for name in [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification,
                 AVAudioSession.routeChangeNotification, UIApplication.willTerminateNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
        guard let self, self.session == token else { return }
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
    state = "starting"
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      guard let self, self.session == token else { return }
      if self.now >= self.deadline { self.stop("expired"); return }
      let last = self.feed.timing().0
      if self.settling {
        if self.now - self.waitingSince > 3 { self.stop("unconfirmed") }
        return
      }
      if let entered = self.backgroundSince, last > entered, UIApplication.shared.applicationState == .background {
        self.backgroundAudio = true
      }
      if self.engine?.isRunning != true || self.now - max(last, self.start) > 4 { self.stop("lost"); return }
      if last > 0 { self.state = "running" }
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
    req.taskHint = .confirmation
    settling = false
    cycle = now
    feed.replace(req, deadline: deadline)
    task?.cancel()
    task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, self.generation == id, self.engine != nil else { return }
        if self.now >= self.deadline { self.stop("expired"); return }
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
          if result.isFinal && exact {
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
  public func definition() -> ModuleDefinition {
    Name("SMLVoiceLab")
    AsyncFunction("begin") { (words: String, minutes: Int) -> [String: Any] in
      self.trial.begin(words, minutes)
      return self.trial.snapshot()
    }.runOnQueue(.main)
    AsyncFunction("read") { () -> [String: Any] in self.trial.snapshot() }.runOnQueue(.main)
    AsyncFunction("stop") { () -> [String: Any] in
      self.trial.stop("stopped")
      return self.trial.snapshot()
    }.runOnQueue(.main)
    let active = trial
    OnDestroy {
      DispatchQueue.main.async { active.stop("stopped") }
    }
  }
}
