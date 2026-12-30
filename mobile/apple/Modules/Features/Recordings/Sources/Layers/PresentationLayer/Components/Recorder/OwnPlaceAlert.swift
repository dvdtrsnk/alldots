import CoreKit
import SwiftUI

extension View {

    /// Says once that the recording in `recorder` goes to the person's own recordings, as they can only read the
    /// project now. It belongs to the screen rather than the recorder panel, which leaves with the hand-over.
    func tellsOwnPlace(_ recorder: RecorderViewModel) -> some View {
        modifier(OwnPlaceAlert(recorder: recorder))
    }
}

private struct OwnPlaceAlert: ViewModifier {

    @ObservedObject var recorder: RecorderViewModel

    func body(content: Content) -> some View {
        content.alert(
            Text("recorder.ownPlace", bundle: .module),
            isPresented: Binding(
                get: { recorder.state.ownPlace },
                // Discarding an idle recorder only clears what it says; nothing handed over is deleted.
                set: { shown in if !shown { recorder.send(.discard) } }
            )
        ) {
            Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
        }
    }
}
