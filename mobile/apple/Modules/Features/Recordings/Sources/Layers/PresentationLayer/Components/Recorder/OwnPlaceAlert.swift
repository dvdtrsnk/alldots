import CoreKit
import SwiftUI

extension View {

    /// Says once that the recording in `recorder` was interrupted, and then where it went instead of where it was made:
    /// to the person's own recordings, as they can only read the project now, or onto the device, as its person is not
    /// signed in. It belongs to the screen rather than the recorder panel, which leaves with the recording. One message
    /// waits for the other, and for the answer to `question`.
    func tellsRecordingEnd(_ recorder: RecorderViewModel, after question: RecordingLeaveQuestion) -> some View {
        modifier(RecordingEndAlerts(recorder: recorder, question: question))
    }
}

private struct RecordingEndAlerts: ViewModifier {

    @ObservedObject var recorder: RecorderViewModel
    @ObservedObject var question: RecordingLeaveQuestion
    @State private var interruption = InterruptionMessage()

    func body(content: Content) -> some View {
        let isInterruptionDue = interruption.isDue(recorder.state)
        content
            .alert(
                Text("recorder.interrupted", bundle: .module),
                isPresented: Binding(
                    get: { isInterruptionDue && !question.isAsking },
                    set: { shown in if !shown { interruption.close() } }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            }
            .onChange(of: recorder.state.interrupted) { interruption.follow(recorder.state) }
            .modifier(OwnPlaceAlert(
                recorder: recorder, text: "recorder.ownPlace", isTold: \.ownPlace, waits: isInterruptionDue
            ))
            .modifier(OwnPlaceAlert(
                recorder: recorder, text: "recorder.keptForItsPerson", isTold: \.keptForItsPerson,
                waits: isInterruptionDue
            ))
    }
}

private struct OwnPlaceAlert: ViewModifier {

    @ObservedObject var recorder: RecorderViewModel
    let text: LocalizedStringKey
    let isTold: KeyPath<RecorderState, Bool>
    let waits: Bool

    func body(content: Content) -> some View {
        content.alert(
            Text(text, bundle: .module),
            isPresented: Binding(
                get: { recorder.state[keyPath: isTold] && !waits },
                // Discarding an idle recorder only clears what it says; nothing handed over is deleted.
                set: { shown in if !shown { recorder.send(.discard) } }
            )
        ) {
            Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
        }
    }
}
