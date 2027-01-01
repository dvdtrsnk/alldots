import CoreKit
import SwiftUI

extension View {

    /// Says once where the recording in `recorder` went instead of where it was made: to the person's own recordings,
    /// as they can only read the project now, or onto the device, as its person is not signed in. It belongs to the
    /// screen rather than the recorder panel, which leaves with the hand-over.
    func tellsOwnPlace(_ recorder: RecorderViewModel) -> some View {
        modifier(OwnPlaceAlert(recorder: recorder, text: "recorder.ownPlace", isTold: \.ownPlace))
            .modifier(OwnPlaceAlert(recorder: recorder, text: "recorder.keptForItsPerson", isTold: \.keptForItsPerson))
    }
}

private struct OwnPlaceAlert: ViewModifier {

    @ObservedObject var recorder: RecorderViewModel
    let text: LocalizedStringKey
    let isTold: KeyPath<RecorderState, Bool>

    func body(content: Content) -> some View {
        content.alert(
            Text(text, bundle: .module),
            isPresented: Binding(
                get: { recorder.state[keyPath: isTold] },
                // Discarding an idle recorder only clears what it says; nothing handed over is deleted.
                set: { shown in if !shown { recorder.send(.discard) } }
            )
        ) {
            Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
        }
    }
}
