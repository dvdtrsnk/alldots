import RecordingsFeature

/// Routes of the Recordings feature, on the stack of the tab its screen was created for: a transcript and the notes of
/// an event push onto that stack, and the sheet of a task or an event is presented over it, an event's on its page.
/// The router of a shared space opens the transcripts, notes, tasks and events of that space; a transcript that names
/// its own space opens in that one.
@MainActor
final class AppRecordingsRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let space: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppRecordingsRouter: RecordingsRouting {

    func showTranscript(recordingId: String, spaceId: String?) {
        context.push(.transcript(recordingId: recordingId, tab: tab, space: spaceId ?? space), in: tab)
    }

    func showEvent(eventId: String) {
        context.showDetails(kind: .event, id: eventId, from: tab, opening: .page, space: space)
    }

    func showNotes(eventId: String) {
        context.push(.notes(itemId: eventId, tab: tab, space: space), in: tab)
    }

    func showTask(taskId: String) {
        context.showDetails(kind: .task, id: taskId, from: tab, space: space)
    }

    func showEventDetails(eventId: String) {
        context.showDetails(kind: .event, id: eventId, from: tab, space: space)
    }
}
