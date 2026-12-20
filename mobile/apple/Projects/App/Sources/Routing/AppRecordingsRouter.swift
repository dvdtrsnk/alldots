import RecordingsFeature

/// Routes of the Recordings feature, on the stack of the tab its screen was created for: a transcript and the notes of
/// an event push onto that stack, and the sheet of a task or an event is presented over it, an event's on its page.
/// The router of a shared space opens the transcripts, tasks and events of that space; the notes of an event are the
/// person's own, so that route does nothing there.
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

    func showTranscript(recordingId: String) {
        context.push(.transcript(recordingId: recordingId, tab: tab, space: space), in: tab)
    }

    func showEvent(eventId: String) {
        context.showDetails(kind: .event, id: eventId, from: tab, opening: .page, space: space)
    }

    func showNotes(eventId: String) {
        guard space == nil else { return }
        context.push(.notes(itemId: eventId, tab: tab), in: tab)
    }

    func showTask(taskId: String) {
        context.showDetails(kind: .task, id: taskId, from: tab, space: space)
    }

    func showEventDetails(eventId: String) {
        context.showDetails(kind: .event, id: eventId, from: tab, space: space)
    }
}
