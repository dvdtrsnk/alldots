#if os(iOS)
import MessageUI
import SwiftUI

/// The system message composer (`MFMessageComposeViewController` of MessageUI), which SwiftUI has no view for: iOS
/// only, with UIKit reached through `import SwiftUI`. It opens with the recipients and the text filled in; the person
/// sends or cancels it, and `onFinish` is called either way. Whoever shows it closes it.
public struct MessageComposer: UIViewControllerRepresentable {

    // MARK: - Shared
    /// Whether this device can send text messages (never the simulator, nor an iPad without Messages set up).
    public static var canSendText: Bool {
        MFMessageComposeViewController.canSendText()
    }

    // MARK: - Dependencies
    private let recipients: [String]
    private let body: String
    private let onFinish: @MainActor () -> Void

    // MARK: - Init
    public init(recipients: [String], body: String, onFinish: @escaping @MainActor () -> Void) {
        self.recipients = recipients
        self.body = body
        self.onFinish = onFinish
    }

    // MARK: - Methods
    public func makeUIViewController(context: Context) -> MFMessageComposeViewController {
        let composer = MFMessageComposeViewController()
        composer.recipients = recipients
        composer.body = body
        composer.messageComposeDelegate = context.coordinator
        return composer
    }

    public func updateUIViewController(_ composer: MFMessageComposeViewController, context: Context) {}

    public func makeCoordinator() -> Coordinator {
        Coordinator(onFinish: onFinish)
    }
}

// MARK: - Coordinator
extension MessageComposer {

    /// The composer's delegate, which reports that the composer ended. MessageUI calls it on the main thread, as the
    /// composer is a view controller; its protocol is not marked so, hence the `@preconcurrency` conformance.
    @MainActor
    public final class Coordinator: NSObject, @preconcurrency MFMessageComposeViewControllerDelegate {

        // MARK: - Dependencies
        private let onFinish: @MainActor () -> Void

        // MARK: - Init
        init(onFinish: @escaping @MainActor () -> Void) {
            self.onFinish = onFinish
        }

        // MARK: - Methods
        public func messageComposeViewController(
            _ controller: MFMessageComposeViewController,
            didFinishWith result: MessageComposeResult
        ) {
            onFinish()
        }
    }
}
#endif
