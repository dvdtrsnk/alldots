import CoreKit

/// The recorder, the transcript and the event page of the tenant `spaceId`, the person's own with nil: the factory of
/// every tenant's content has none of the three.
extension ScreenModelFactory {

    func recorder(eventId: String?, in spaceId: String?) -> any RecorderScreenModel {
        guard let spaceId else { return makeRecorder(eventId: eventId) }
        return makeSpace(spaceId: spaceId).makeRecorder(eventId: eventId)
    }

    func transcript(_ id: String, in spaceId: String?) -> any TranscriptScreenModel {
        guard let spaceId else { return makeTranscript(transcriptId: id) }
        return makeSpace(spaceId: spaceId).makeTranscript(transcriptId: id)
    }

    func meeting(_ eventId: String, in spaceId: String?) -> any MeetingScreenModel {
        guard let spaceId else { return makeMeeting(eventId: eventId) }
        return makeSpace(spaceId: spaceId).makeMeeting(eventId: eventId)
    }
}

// MARK: - Shared projects
extension TranscriptContextItem {

    /// The name as VoiceOver reads it, which says that a project is shared.
    var spokenName: String {
        isShared ? name + ", " + String(localized: "project.shared", bundle: .module) : name
    }
}

extension ProjectRef {

    /// The path as VoiceOver reads it, which says that a project is shared.
    var spokenPath: String {
        let path = ProjectPath.text(path)
        return isShared ? path + ", " + String(localized: "project.shared", bundle: .module) : path
    }
}
