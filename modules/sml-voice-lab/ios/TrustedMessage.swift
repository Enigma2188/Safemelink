import UIKit
import MessageUI
import ExpoModulesCore

// Present one recipient at a time. Never interpret handoff as delivery.
final class TrustedMessage: NSObject, MFMessageComposeViewControllerDelegate {
  private var pending: Promise?
  private weak var active: MFMessageComposeViewController?
  func open(_ phone: String, _ body: String, _ promise: Promise) {
    guard pending == nil, UIApplication.shared.applicationState == .active,
          phone.range(of: #"^\+?[0-9]{6,15}$"#, options: .regularExpression) != nil,
          !body.isEmpty, MFMessageComposeViewController.canSendText(),
          let root = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive })?.windows.first(where: { $0.isKeyWindow })?.rootViewController
    else { promise.resolve("unavailable"); return }
    var presenter = root
    while let next = presenter.presentedViewController { presenter = next }
    guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed,
          !(presenter is UIAlertController) else { promise.resolve("unavailable"); return }
    let vc = MFMessageComposeViewController()
    vc.recipients = [phone]
    vc.body = body
    vc.messageComposeDelegate = self
    vc.isModalInPresentation = true
    active = vc
    pending = promise
    presenter.present(vc, animated: true)
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak vc] in
      guard let self, self.active === vc, vc?.presentingViewController == nil else { return }
      self.finish("unavailable")
    }
  }
  private func finish(_ state: String) {
    let promise = pending
    pending = nil
    active = nil
    promise?.resolve(state)
  }
  func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
    guard controller === active else { return }
    controller.dismiss(animated: true) { [weak self] in
      self?.finish(result == .sent ? "submitted" : (result == .cancelled ? "cancelled" : "failed"))
    }
  }
}
