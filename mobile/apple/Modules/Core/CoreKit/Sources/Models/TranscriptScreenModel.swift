import Foundation

public enum TranscriptPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

public enum TranscriptTab: Equatable, Sendable {

    case summary
    case transcript
}

/// What became of an action item: a task was made of it (`added`), the person follows it (`noted`).
public enum TranscriptActionState: Equatable, Sendable {

    case open
    case added
    case noted
    case dismissed
}

/// A project, company or person of the transcript; `inherited` is true while it follows the event and `isShared`
/// marks the root of a shared project.
public struct TranscriptContextItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let inherited: Bool
    public let isShared: Bool

    public init(id: String, name: String, inherited: Bool, isShared: Bool = false) {
        self.id = id
        self.name = name
        self.inherited = inherited
        self.isShared = isShared
    }
}

public enum TranscriptProjectsPhase: Equatable, Sendable {

    case loading
    case ready
    case error
}

/// The choice of the project of a transcript: the projects the person may write to.
public struct TranscriptProjectPicker: Equatable, Sendable {

    public let projects: [ProjectRef]
    public let phase: TranscriptProjectsPhase

    public init(projects: [ProjectRef] = [], phase: TranscriptProjectsPhase = .loading) {
        self.projects = projects
        self.phase = phase
    }
}

public struct TranscriptActionRow: Equatable, Sendable, Identifiable {

    public let id: Int
    public let text: String
    public let ownerLabel: String?
    public let due: String?
    public let state: TranscriptActionState
    public let isMine: Bool
    public let busy: Bool

    public init(
        id: Int,
        text: String,
        ownerLabel: String?,
        due: String?,
        state: TranscriptActionState,
        isMine: Bool,
        busy: Bool
    ) {
        self.id = id
        self.text = text
        self.ownerLabel = ownerLabel
        self.due = due
        self.state = state
        self.isMine = isMine
        self.busy = busy
    }
}

/// What one voice said at `startsAt` seconds; `mapped` is false while the voice is nobody yet.
public struct TranscriptSegmentRow: Equatable, Sendable, Identifiable {

    public let index: Int
    public let speaker: String
    public let label: String
    public let text: String
    public let startsAt: Double
    public let mapped: Bool
    public let active: Bool

    public var id: Int { index }

    public init(
        index: Int,
        speaker: String,
        label: String,
        text: String,
        startsAt: Double,
        mapped: Bool,
        active: Bool
    ) {
        self.index = index
        self.speaker = speaker
        self.label = label
        self.text = text
        self.startsAt = startsAt
        self.mapped = mapped
        self.active = active
    }
}

/// A person the open voice can be given to.
public struct TranscriptCandidateRow: Equatable, Sendable, Identifiable {

    public let personId: String
    public let name: String
    public let current: Bool

    public var id: String { personId }

    public init(personId: String, name: String, current: Bool) {
        self.personId = personId
        self.name = name
        self.current = current
    }
}

/// The player; times are seconds.
public struct TranscriptPlayer: Equatable, Sendable {

    public var available: Bool
    public var failed: Bool
    public var playing: Bool
    public var position: Double
    public var duration: Double
    public var rate: Float

    public init(
        available: Bool = false,
        failed: Bool = false,
        playing: Bool = false,
        position: Double = 0,
        duration: Double = 0,
        rate: Float = 1
    ) {
        self.available = available
        self.failed = failed
        self.playing = playing
        self.position = position
        self.duration = duration
        self.rate = rate
    }
}

public struct TranscriptState: Equatable, Sendable {

    public var phase: TranscriptPhase
    public var failure: FailureKind?
    public var refreshing: Bool
    public var title: String
    public var date: String?
    public var durationSeconds: Int?
    public var language: String?
    public var status: RecordingStatus?
    public var eventId: String?
    public var eventName: String?
    public var project: TranscriptContextItem?
    public var company: TranscriptContextItem?
    public var people: [TranscriptContextItem]
    public var summary: String?
    public var decisions: [String]
    public var actionItems: [TranscriptActionRow]
    public var tab: TranscriptTab
    public var query: String
    public var segments: [TranscriptSegmentRow]
    public var matchCount: Int
    public var speakerMenu: String?
    public var candidates: [TranscriptCandidateRow]
    /// Whether the candidates of the open menu are still being asked for.
    public var candidatesLoading: Bool
    public var player: TranscriptPlayer
    public var working: Bool
    public var writeFailure: Failed?
    /// Whether there is something to read: the recording is done or some of its words are known, whatever the search
    /// keeps of them.
    public var readable: Bool
    /// A transcript of a shared space, whose event has no page to open.
    public var inSpace: Bool
    /// A member of a space who can only read: no speaker is named and no action item is taken up.
    public var readOnly: Bool
    /// The open choice of a project, and the move it led to.
    public var picker: TranscriptProjectPicker?
    public var move: ItemMoveView
    /// Whether the person can change the project.
    public var canSetProject: Bool
    /// In a shared project, the person's own people who have no copy there; they are listed after `candidates`.
    public var ownCandidates: [TranscriptCandidateRow]
    /// The question before a person of the person's own is brought into the shared project to speak there.
    public var bring: BringQuestion?

    public init(
        phase: TranscriptPhase = .loading,
        failure: FailureKind? = nil,
        refreshing: Bool = false,
        title: String = "",
        date: String? = nil,
        durationSeconds: Int? = nil,
        language: String? = nil,
        status: RecordingStatus? = nil,
        eventId: String? = nil,
        eventName: String? = nil,
        project: TranscriptContextItem? = nil,
        company: TranscriptContextItem? = nil,
        people: [TranscriptContextItem] = [],
        summary: String? = nil,
        decisions: [String] = [],
        actionItems: [TranscriptActionRow] = [],
        tab: TranscriptTab = .summary,
        query: String = "",
        segments: [TranscriptSegmentRow] = [],
        matchCount: Int = 0,
        speakerMenu: String? = nil,
        candidates: [TranscriptCandidateRow] = [],
        candidatesLoading: Bool = false,
        player: TranscriptPlayer = TranscriptPlayer(),
        working: Bool = false,
        writeFailure: Failed? = nil,
        readable: Bool = false,
        inSpace: Bool = false,
        readOnly: Bool = false,
        picker: TranscriptProjectPicker? = nil,
        move: ItemMoveView = ItemMoveView(),
        canSetProject: Bool = false,
        ownCandidates: [TranscriptCandidateRow] = [],
        bring: BringQuestion? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.refreshing = refreshing
        self.title = title
        self.date = date
        self.durationSeconds = durationSeconds
        self.language = language
        self.status = status
        self.eventId = eventId
        self.eventName = eventName
        self.project = project
        self.company = company
        self.people = people
        self.summary = summary
        self.decisions = decisions
        self.actionItems = actionItems
        self.tab = tab
        self.query = query
        self.segments = segments
        self.matchCount = matchCount
        self.speakerMenu = speakerMenu
        self.candidates = candidates
        self.candidatesLoading = candidatesLoading
        self.player = player
        self.working = working
        self.writeFailure = writeFailure
        self.readable = readable
        self.inSpace = inSpace
        self.readOnly = readOnly
        self.picker = picker
        self.move = move
        self.canSetProject = canSetProject
        self.ownCandidates = ownCandidates
        self.bring = bring
    }
}

/// What the person does with the project of the transcript.
public enum TranscriptProjectAction: Equatable, Sendable {

    case openPicker
    /// Reads the projects of the open picker again.
    case retry
    /// Gives the transcript a project of the picker, or takes it out of any with nil.
    case pick(projectId: String?)
    case closePicker
    case confirmMove
    case dismissMove
}

public enum TranscriptAction: Equatable, Sendable {

    case retry
    case refresh
    case selectTab(TranscriptTab)
    case search(String)
    case seek(seconds: Double)
    case togglePlay
    case cycleRate
    case openSpeakerMenu(speaker: String)
    case closeSpeakerMenu
    case searchOwnPeople(String)
    case assignSpeaker(personId: String?)
    /// Brings the person of `bring` into the shared project and names the voice with the copy.
    case confirmBring
    case dismissBring
    case addTask(itemId: Int)
    case follow(itemId: Int)
    case undo(itemId: Int)
    case project(TranscriptProjectAction)
    case openEvent
    case dismissFailure
}

public enum TranscriptEffect: Equatable, Sendable {

    case openEvent(eventId: String)
    /// Transcripts was switched off: the screen leaves the stack on its own.
    case close
}

public typealias TranscriptScreenModel = ScreenModel<TranscriptState, TranscriptAction, TranscriptEffect>

/// Transcript screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedTranscriptScreenModel =
    ScriptedScreenModel<TranscriptState, TranscriptAction, TranscriptEffect>
