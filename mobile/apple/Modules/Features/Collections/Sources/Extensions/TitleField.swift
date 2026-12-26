import DesignSystem
import SwiftUI

// MARK: - Title
extension View {

    /// Holds the screen while the title is typed, and sends it once the field is left: a title that differs from the
    /// saved one is sent, a blank one goes back to the saved one.
    func sendsTitle(
        _ draft: Binding<String>,
        saved: String,
        isEditing: Bool,
        rename: @escaping (String) -> Void
    ) -> some View {
        holdsScreen(isEditing)
            .onChange(of: isEditing) { _, isEditing in
                guard !isEditing else { return }
                switch LeftTitle(draft: draft.wrappedValue, saved: saved) {
                case .rename: rename(draft.wrappedValue)
                case .restore: draft.wrappedValue = saved
                case .keep: break
                }
            }
    }
}

/// What leaving a title field does with its draft.
enum LeftTitle: Equatable {

    case rename
    case restore
    case keep

    init(draft: String, saved: String) {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            self = .restore
        } else {
            self = draft == saved ? .keep : .rename
        }
    }
}
