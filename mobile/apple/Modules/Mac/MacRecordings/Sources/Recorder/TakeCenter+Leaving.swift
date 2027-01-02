import AppKit
import CoreKit
import MacKit

/// What is asked about a recording in hand when the app is about to quit or the person to sign out.
struct TakeQuestion: Equatable {

    // MARK: - Kind
    enum Kind: Equatable {

        /// The microphone is open, also while it is paused.
        case recording
        /// The file is on its way to the server.
        case sending
        /// The file did not reach the server and is only on this Mac.
        case unsent(FailureKind?)
    }

    // MARK: - Answer
    enum Answer: Equatable {

        /// Go on as it is and leave nothing.
        case stay
        /// Bring it to the server first.
        case save
        case discard
    }

    let kind: Kind

    // MARK: - Init
    /// Nil when nothing of `state` would be lost: a question for the microphone or a refusal holds no recording.
    init?(_ state: RecorderState) {
        switch state.phase {
        case .recording, .paused: kind = .recording
        case .saving, .uploading: kind = .sending
        case .failed where state.problem == .uploadFailed: kind = .unsent(state.failure)
        case .idle, .failed: return nil
        }
    }

    // MARK: - Asking
    @MainActor
    func ask() -> Answer {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: String(localized: "recorder.leave.save", bundle: .module))
        // Escape stays, and only a click discards.
        alert.addButton(withTitle: stay).keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: String(localized: "recorder.leave.discard", bundle: .module))
            .hasDestructiveAction = true
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .save
        case .alertThirdButtonReturn: return .discard
        default: return .stay
        }
    }

    private var title: String {
        switch kind {
        case .recording: String(localized: "recorder.leave.recording", bundle: .module)
        case .sending: String(localized: "recorder.leave.sending", bundle: .module)
        case .unsent: String(localized: "recorder.leave.unsent", bundle: .module)
        }
    }

    private var message: String {
        switch kind {
        case .recording: String(localized: "recorder.leave.recording.message", bundle: .module)
        case .sending: String(localized: "recorder.leave.sending.message", bundle: .module)
        case .unsent(let failure):
            "\(failure.macMessage) \(String(localized: "recorder.leave.unsent.message", bundle: .module))"
        }
    }

    private var stay: String {
        kind == .recording
            ? String(localized: "recorder.leave.stay.recording", bundle: .module)
            : String(localized: "recorder.leave.stay", bundle: .module)
    }
}

// MARK: - Protocol conformance
extension TakeCenter: MacWorkKeeping {

    var hasWork: Bool { question != nil }

    /// Asks what becomes of the recording until it reached the server or was discarded; false when the person stays,
    /// and when the recording they wanted to save left no file, which its bar tells them. What became of a saved one is
    /// read before the app goes.
    func finish() async -> Bool {
        while let question {
            switch await ask(question) {
            case .stay: return false
            case .discard:
                discard()
                return true
            case .save:
                switch question.kind {
                case .recording: take?.store.send(.stop)
                case .sending: break
                case .unsent: take?.store.send(.retry)
                }
                await sent()
                if self.question == nil, take?.store.currentState.phase == .failed { return false }
            }
        }
        await told()
        return true
    }

    /// The session is over: the recorder leaves the recording to this Mac, which keeps it for its person, and what
    /// became of it is told. It is lost only when this Mac could not keep it or the microphone left no file.
    func sessionEnded() {
        guard let take else { return }
        let hadRecording = hasWork
        letGo()
        take.store.send(.leave)
        let left = take.store.currentState
        if left.keptForItsPerson {
            tellOnceKept(take)
        } else if hadRecording, left.phase == .failed {
            tellLoss()
        }
    }

    // MARK: - Private
    private var question: TakeQuestion? { take.flatMap { TakeQuestion($0.store.currentState) } }

    /// Waits until the recording is on the server or failed; a slow connection asks again after `patience`. The failure
    /// from before a retry does not end the wait: only one that comes after the recorder went on does.
    private func sent() async {
        let end = ContinuousClock.now + patience
        var wentOn = false
        while ContinuousClock.now < end, let question {
            switch question.kind {
            case .recording, .sending: wentOn = true
            case .unsent where wentOn: return
            case .unsent: break
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    /// Waits until the person closed what is said of a recording that is over. The recorder is over a moment before
    /// this lets go of it, and only then is everything told.
    private func told() async {
        let end = ContinuousClock.now + patience
        while ContinuousClock.now < end, take?.store.currentState.phase == .idle {
            try? await Task.sleep(for: .milliseconds(50))
        }
        await messagesClosed()
    }
}
