import CoreKit
import MacKit
import SwiftUI

/// The panel that writes something down into the Inbox from any page. It closes once the capture is kept.
struct InboxQuickCapture: View {

    // MARK: - Dependencies
    @StateObject private var capture: InboxCaptureStore
    @StateObject private var draft = InboxCaptureDraft()
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _capture = StateObject(wrappedValue: InboxCaptureStore(models.makeInboxCapture()))
    }

    // MARK: - Body
    var body: some View {
        InboxCaptureField(capture: capture, draft: draft, style: .panel)
            .onChange(of: capture.state.attachment != nil, initial: true) { _, holds in navigator.holdsDraft(holds) }
            .observing(capture) { effect in
                switch effect {
                case .captured: navigator.endCreate()
                case .changed: break
                }
            }
    }
}
