import CoreKit
import MacKit
import SwiftUI

/// The quick create panel of a recording: it starts recording at once and shows the recording that is in hand. Closing
/// it leaves the recording running in its floating window.
struct NewRecordingPanel: View {

    // MARK: - Dependencies
    let eventId: String?
    let models: any ScreenModelFactory
    @ObservedObject private var center = TakeCenter.shared
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var hasStarted = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let take = center.take { TakeBar(take: take, style: .panel) } else { Color.clear.frame(height: 56) }
            Text("recorder.panel.hint", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)
        }
        .padding(14)
        .showsTake()
        .onAppear {
            guard !hasStarted else { return }
            hasStarted = true
            let purpose = eventId.map { TakePurpose.event(id: $0, title: nil, spaceId: nil) } ?? .noEvent
            center.record(purpose, models: models)
        }
        .onChange(of: center.take == nil) { _, isOver in if isOver, hasStarted { navigator.endCreate() } }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.recorder = { _ in ScriptedRecorderScreenModel(state: RecorderState(phase: .recording)) }
    return NewRecordingPanel(eventId: nil, models: models).frame(width: 420)
}
