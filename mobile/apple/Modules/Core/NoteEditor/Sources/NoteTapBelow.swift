import SwiftUI

/// The room below the last block, where a tap adds a line or goes into an empty last one.
struct NoteTapBelow: View {

    let variant: NoteEditorVariant
    let tap: () -> Void

    var body: some View {
        Color.clear
            .frame(maxWidth: .infinity, minHeight: variant == .full ? 160 : 44)
            .contentShape(Rectangle())
            .onTapGesture(perform: tap)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(Text("noteEditor.tapBelow", bundle: .module))
            .accessibilityIdentifier(NoteEditorIdentifiers.tapBelow)
    }
}
