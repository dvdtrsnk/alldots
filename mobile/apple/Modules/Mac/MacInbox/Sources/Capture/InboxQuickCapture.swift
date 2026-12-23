import CoreKit
import MacKit
import SwiftUI

/// The panel that writes something down into the Inbox from any page. It closes once the capture is kept, unless
/// something was written since or a file given since could not be read.
struct InboxQuickCapture: View {

    // MARK: - Dependencies
    @StateObject private var capture: InboxCaptureStore
    @StateObject private var draft: InboxCaptureDraft
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Init
    init(models: any ScreenModelFactory, draft: @autoclosure @escaping () -> InboxCaptureDraft = InboxCaptureDraft()) {
        _draft = StateObject(wrappedValue: draft())
        _capture = StateObject(wrappedValue: InboxCaptureStore(models.makeInboxCapture()))
    }

    // MARK: - Body
    var body: some View {
        InboxCaptureField(capture: capture, draft: draft, style: .panel)
            .onChange(of: holdsFile, initial: true) { _, holds in navigator.holdsDraft(holds) }
            .observing(capture) { effect in
                switch effect {
                case .captured:
                    draft.captured()
                    if draft.isEmpty(with: capture.currentState.attachment), !draft.hasProblem {
                        navigator.endCreate()
                    }
                case .changed: break
                }
            }
    }

    private var holdsFile: Bool {
        draft.isReading || capture.state.attachment != nil || draft.waitingFile != nil
    }
}
