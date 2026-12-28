/// Accessibility identifiers of the area's elements, `recordings.<element>`, `recorder.`, `transcript.` and `meeting.`.
enum MacRecordingsIdentifiers {

    // MARK: - List
    static let page = "recordings.page"
    static let unavailable = "recordings.unavailable"
    static let project = "transcript.project"
    static let projectSearch = "transcript.project.search"
    /// Followed by the id of the project.
    static let projectOptionPrefix = "transcript.project.option."
    static let projectNone = "transcript.project.none"
    static let projectRetry = "transcript.project.retry"
    /// Followed by the id of the recording.
    static let rowPrefix = "recordings.row."
    static let importButton = "recordings.import"
    static let record = "recorder.record"

    // MARK: - Recorder
    static let panel = "recorder.panel"
    static let stop = "recorder.stop"
    static let pause = "recorder.pause"
    static let discard = "recorder.discard"
    static let discardConfirm = "recorder.discard.confirm"
    static let keep = "recorder.keep"
    static let retry = "recorder.retry"
    static let clock = "recorder.clock"
    static let problem = "recorder.problem"
    static let cancel = "recorder.cancel"
    static let openPage = "recorder.openPage"
    static let openSettings = "recorder.openSettings"

    // MARK: - Transcript
    static let transcript = "transcript.page"
    static let tabs = "transcript.tabs"
    static let search = "transcript.search"
    static let segmentPrefix = "transcript.segment."
    static let timePrefix = "transcript.time."
    static let speakerPrefix = "transcript.speaker."
    static let candidatePrefix = "transcript.candidate."
    static let clearSpeaker = "transcript.speaker.clear"
    static let actionPrefix = "transcript.action."
    static let play = "transcript.play"
    static let rate = "transcript.rate"
    static let scrubber = "transcript.scrubber"
    static let follow = "transcript.follow"
    static let event = "transcript.event"

    // MARK: - Meeting
    static let meeting = "meeting.page"
    static let taskPrefix = "meeting.task."
    static let taskDonePrefix = "meeting.task.done."
    static let suggestionPrefix = "meeting.suggestion."
    static let newTask = "meeting.newTask"
    static let notes = "meeting.notes"
    static let details = "meeting.details"
}
