import CoreKit
import MacKit
import SwiftUI

/// The Recordings area: the recordings, a transcript, the page of an event and the recorder.
public enum MacRecordingsPages: MacAreaPages {

    /// Opens a page in the main window in front, or in a new one when none is open, for the window that floats over
    /// other apps and belongs to no window of the app. The app provides it.
    @MainActor public static var openPage: (MacDestination) -> Void = { _ in }

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .recordings: AnyView(RecordingsPage(models: models))
        case .transcript(let id, let spaceId):
            AnyView(TranscriptPage(recordingId: id, spaceId: spaceId, models: models))
        case .meeting(let eventId, let spaceId):
            AnyView(MeetingPage(eventId: eventId, spaceId: spaceId, models: models))
        default: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .recording(let eventId) = what else { return nil }
        return AnyView(NewRecordingPanel(eventId: eventId, models: models))
    }
}
