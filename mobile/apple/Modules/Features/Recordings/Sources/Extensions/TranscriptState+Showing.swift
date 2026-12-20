import CoreKit

// MARK: - Showing
extension TranscriptState {

    /// Whether the transcript offers a change: naming a voice and taking up an action item. A member of a space who
    /// can only read has none.
    var offersChanges: Bool { !readOnly }

    /// Whether the event of the recording opens its page. A shared space has no event pages, so there the event is only
    /// named.
    var opensEventPage: Bool { !inSpace }

    /// Whether the notes that explain what Semp does with the recording are shown. A shared space has no Semp.
    var explainsSemp: Bool { !inSpace }
}
