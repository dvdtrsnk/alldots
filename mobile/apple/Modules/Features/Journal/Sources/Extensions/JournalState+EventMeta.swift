import CoreKit
import Foundation

// MARK: - Event meta
extension JournalState {

    /// The line under an event's title: its place, or what the row is when it has none, then whether its transcript is
    /// ready. The mark of a ready transcript belongs to the Transcripts app module and shows only while it is switched
    /// on.
    func meta(of event: JournalEvent) -> String {
        let first = event.place ?? String(localized: "journal.event.default", bundle: .module)
        guard transcriptsEnabled, event.hasTranscript else { return first }
        return "\(first) · \(String(localized: "journal.event.transcriptReady", bundle: .module))"
    }
}
