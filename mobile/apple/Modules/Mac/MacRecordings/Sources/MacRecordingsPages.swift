import CoreKit
import MacKit
import SwiftUI

/// The Recordings area: the recordings, a transcript, the page of an event and the recorder.
public enum MacRecordingsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .recordings: AnyView(RecordingsPage(models: models))
        case .transcript(let id): AnyView(TranscriptPage(recordingId: id, models: models))
        case .meeting(let eventId): AnyView(MeetingPage(eventId: eventId, models: models))
        default: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .recording(let eventId) = what else { return nil }
        return AnyView(NewRecordingPanel(eventId: eventId, models: models))
    }
}
