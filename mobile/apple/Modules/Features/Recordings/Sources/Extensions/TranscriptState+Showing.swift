import CoreKit

// MARK: - Showing
extension TranscriptState {

    /// What a tap on the project of the recording does; `nil` for a person who may not change it, for whom the row is
    /// no button.
    var projectRowAction: TranscriptAction? { canSetProject ? .project(.openPicker) : nil }

    /// Whether the transcript offers a change: naming a voice and taking up an action item. A member of a space who
    /// can only read has none.
    var offersChanges: Bool { !readOnly }

    /// Whether the notes that explain what Semp does with the recording are shown. A shared space has no Semp.
    var explainsSemp: Bool { !inSpace }
}
