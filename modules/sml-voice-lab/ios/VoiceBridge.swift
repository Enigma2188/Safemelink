import UIKit
import Security
import AudioToolbox
import ExpoModulesCore
import UserNotifications

// Main queue only. No account data, transcripts or credentials enter a notification.
final class VoiceBridge {
  private var task = UIBackgroundTaskIdentifier.invalid
  private var ticket = ""
  private var accepted = false
  private var matchedAt = 0.0
  private var matchedWall = 0.0
  private var now: Double { ProcessInfo.processInfo.systemUptime }

  func reserve(_ id: String) -> Bool {
    guard !id.isEmpty, ticket.isEmpty else { return false }
    ticket = id
    return true
  }

  private func timeout(_ id: String) {
    guard owns(id) else { return }
    let content = UNMutableNotificationContent()
    content.title = "SafeMeLink"
    content.body = "Esito non confermato. Apri subito l’app e verifica l’SOS."
    content.sound = .default
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "sml-voice-timeout", content: content, trigger: nil), withCompletionHandler: nil)
    release(id)
  }

  func result(_ id: String, _ reason: String, _ promise: Promise) {
    guard ticket == id, reason == "match" else {
      release(id)
      promise.resolve(reason == "match" ? "stopped" : reason)
      return
    }
    matchedAt = now
    matchedWall = Date().timeIntervalSince1970
    task = UIApplication.shared.beginBackgroundTask(withName: "VoiceCountdown") { [weak self] in
      self?.timeout(id)
    }
    guard task != .invalid else {
      timeout(id)
      promise.resolve("unavailable")
      return
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
      if self?.accepted == false { self?.timeout(id) }
    }
    promise.resolve("match")
  }

  func accept(_ id: String) -> Bool {
    guard ticket == id, task != .invalid, !accepted, now - matchedAt < 2,
          abs(Date().timeIntervalSince1970 - matchedWall) < 2 else { return false }
    accepted = true
    AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
    if UIApplication.shared.applicationState != .active {
      let content = UNMutableNotificationContent()
      content.title = "SafeMeLink"
      content.body = "Frase riconosciuta. Apri subito l’app per controllare o annullare il conto alla rovescia."
      UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil), withCompletionHandler: nil)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 27) { [weak self] in self?.timeout(id) }
    return true
  }
  func owns(_ id: String) -> Bool { !id.isEmpty && ticket == id }
  func release(_ id: String) {
    guard owns(id) else { return }
    if accepted {
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: [id])
      center.removeDeliveredNotifications(withIdentifiers: [id])
    }
    if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
    task = .invalid
    ticket = ""
    accepted = false
  }
  func close() { release(ticket) }
}

enum PhraseStore {
  static func access(_ owner: String, _ value: String?) -> String {
    guard !owner.isEmpty else { return "error" }
    var query: [String:Any] = [kSecClass as String:kSecClassGenericPassword,
      kSecAttrService as String:"com.tiziano.safemelink.voice.v1", kSecAttrAccount as String:owner]
    if let value {
      if value.isEmpty {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound ? "ok" : "error"
      }
      let changes: [String:Any] = [kSecValueData as String:Data(value.utf8),
        kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
      var status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
      if status == errSecItemNotFound {
        query.merge(changes) { _, new in new }
        status = SecItemAdd(query as CFDictionary, nil)
      }
      return status == errSecSuccess ? "ok" : "error"
    }
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return "" }
    guard status == errSecSuccess, let bytes = item as? Data else { return "#error" }
    return String(data: bytes, encoding: .utf8) ?? "#error"
  }
}
