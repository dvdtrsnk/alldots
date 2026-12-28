import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI

/// Who speaks, where the person has people of their own to offer besides the project's: a menu cannot head them.
struct SpeakerSheet: View {

    // MARK: - Dependencies
    let candidates: [TranscriptCandidateRow]
    let own: [TranscriptCandidateRow]
    /// Whether the voice is somebody already, who can be taken off.
    let clears: Bool
    let assign: (String?) -> Void
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List {
                Section { ForEach(candidates) { row($0) } }
                Section {
                    ForEach(own) { row($0) }
                } header: {
                    Text(verbatim: BringText.ownHeading)
                }
                if clears {
                    Button(role: .destructive) { assign(nil) } label: {
                        Text("transcript.speakerMenu.clear", bundle: .module)
                    }
                    .listRowButton()
                }
            }
            .navigationTitle(Text("transcript.speakerMenu.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(action: close) { Text("common.cancel", bundle: .module) }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(RecordingsIdentifiers.speakerSheet)
    }
}

// MARK: - Subviews
private extension SpeakerSheet {

    func row(_ candidate: TranscriptCandidateRow) -> some View {
        Button { assign(candidate.personId) } label: {
            HStack {
                Text(candidate.name).foregroundStyle(Color.primary)
                Spacer()
                if candidate.current { Image(systemName: "checkmark").accessibilityHidden(true) }
            }
            .contentShape(Rectangle())
        }
        .listRowButton()
        .accessibilityAddTraits(candidate.current ? .isSelected : [])
    }
}
