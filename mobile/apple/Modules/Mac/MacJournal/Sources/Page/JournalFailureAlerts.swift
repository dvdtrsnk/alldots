import CoreKit
import MacKit
import SwiftUI

/// Tells why a capture or a change of a captured item was not saved, and why an attachment could not be opened.
struct JournalFailureAlerts: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var diary: JournalStore
    @ObservedObject var capture: JournalCaptureStore

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text("journal.capture.failed", bundle: .module),
                isPresented: isShown(capture.state.failure) { capture.send(.dismissFailure) },
                presenting: capture.state.failure,
                actions: { _ in dismiss },
                message: { Text(verbatim: $0.kind.macMessage) }
            )
            .alert(
                Text("journal.inbox.changeFailed", bundle: .module),
                isPresented: isShown(capture.state.changeFailure) { capture.send(.dismissFailure) },
                presenting: capture.state.changeFailure,
                actions: { _ in dismiss },
                message: { Text(verbatim: $0.kind.macMessage) }
            )
            .alert(
                Text("journal.attachment.failed", bundle: .module),
                isPresented: isShown(diary.state.attachment?.failure) { diary.send(.closeAttachment) },
                presenting: diary.state.attachment?.failure,
                actions: { _ in dismiss },
                message: { Text(verbatim: $0.kind.macMessage) }
            )
    }

    private var dismiss: some View {
        Button(role: .cancel) {} label: { Text("journal.problem.dismiss", bundle: .module) }
    }

    /// Whether the alert of `failure` shows; closing it calls `close`.
    private func isShown(_ failure: Failed?, close: @escaping @MainActor () -> Void) -> Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { close() } })
    }
}
