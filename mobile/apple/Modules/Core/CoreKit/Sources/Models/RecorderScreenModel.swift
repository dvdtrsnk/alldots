import Foundation

/// Where a recording is: nothing happens, the microphone is open (recording or paused), the take is being closed into
/// a file, the file goes to the server, or something failed.
public enum RecorderPhase: Equatable, Sendable {

    case idle
    case recording
    case paused
    case saving
    case uploading
    case failed
}

/// What went wrong. `anotherRecording` is a start refused because another recorder's recording runs in the app.
public enum RecorderProblem: Equatable, Sendable {

    case permissionDenied
    case startFailed
    case anotherRecording
    case captureFailed
    case importFailed
    case uploadFailed
}

/// The recorder. `levels` are the last loudness readings from 0 to 1, newest last.
public struct RecorderState: Equatable, Sendable {

    public var phase: RecorderPhase
    public var elapsedSeconds: Int
    public var levels: [Float]
    public var problem: RecorderProblem?
    public var failure: FailureKind?
    /// True while the screen must not be left: the take is open or its file is still on its way.
    public var busy: Bool
    /// Whether `retry` does something: a file that could not be read is chosen again, not retried.
    public var canRetry: Bool
    /// The person can only read the space now and the recording goes to their own recordings; the recorder is idle.
    public var ownPlace: Bool
    /// The recording belongs to the person who was signed in when it began and is not any more, and the device keeps it
    /// until they are again; the recorder is idle.
    public var keptForItsPerson: Bool
    /// The device ended the recording by itself, and it holds what was recorded until then; true until the person's
    /// next action.
    public var interrupted: Bool

    public init(
        phase: RecorderPhase = .idle,
        elapsedSeconds: Int = 0,
        levels: [Float] = [],
        problem: RecorderProblem? = nil,
        failure: FailureKind? = nil,
        busy: Bool = false,
        canRetry: Bool = false,
        ownPlace: Bool = false,
        keptForItsPerson: Bool = false,
        interrupted: Bool = false
    ) {
        self.phase = phase
        self.elapsedSeconds = elapsedSeconds
        self.levels = levels
        self.problem = problem
        self.failure = failure
        self.busy = busy
        self.canRetry = canRetry
        self.ownPlace = ownPlace
        self.keptForItsPerson = keptForItsPerson
        self.interrupted = interrupted
    }
}

public enum RecorderAction: Equatable, Sendable {

    case start
    case pause
    case resume
    case stop
    /// Throws away the take or the file, also one on its way, and gives up a question for the microphone.
    case discard
    /// Leaves the recording to the device at once, as the end of the screen does, and gives up a question for the
    /// microphone. The state then says whether the device has it.
    case leave
    case retry
    /// Sends the audio or video file at `path` as a recording.
    case importFile(path: String)
}

public enum RecorderEffect: Equatable, Sendable {

    /// The recording reached the server; the lists of recordings should read again.
    case uploaded
}

public typealias RecorderScreenModel = ScreenModel<RecorderState, RecorderAction, RecorderEffect>

/// Recorder screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedRecorderScreenModel = ScriptedScreenModel<RecorderState, RecorderAction, RecorderEffect>
