import Combine
import CoreKit

/// What is being written into the Inbox and what is told about it.
@MainActor
final class InboxCaptureDraft: ObservableObject {

    // MARK: - Notice
    enum Notice: Equatable {

        /// The capture is kept: on the server, or on the device until the server can be reached.
        case captured
        /// Several files were given at once; a capture takes one.
        case oneFile
        case problem(CaptureFileProblem)
    }

    // MARK: - Published Properties
    @Published var text = ""
    @Published var notice: Notice?
    /// A request to put the keyboard into the field.
    @Published var focusRequests = 0
    /// A request to send what is written, from the menu bar.
    @Published var sendRequests = 0
    /// A file that came while a capture was on its way and belongs to the next one. A refused capture keeps its own
    /// file until it goes through or the person takes that file off.
    @Published var waitingFile: CaptureFile?
    /// How many files are being read, which are no part of the capture yet.
    @Published private var readings = 0
    /// Whether what is written was sent and did not go through yet; a refused capture stays so until it is sent again.
    @Published private var isSubmitted = false

    // MARK: - Properties
    /// The file of the capture that was sent last, until it goes through or the person takes the file off.
    var submittedFile: InboxCaptureAttachment?
    /// The reading that was asked for last.
    private var reading: Task<Void, Never>?
    private var isStopped = false

    // MARK: - Methods
    /// Whether a file is being read. A capture sent now would go without it.
    var isReading: Bool { readings > 0 }

    /// Whether a file could not be attached, until the next one is given or the capture is sent.
    var hasProblem: Bool {
        if case .problem = notice { true } else { false }
    }

    /// Whether nothing is written, with the file `attachment`. A file that is still being read is written.
    func isEmpty(with attachment: InboxCaptureAttachment?) -> Bool {
        !isReading && attachment == nil && waitingFile == nil
            && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func submit(with attachment: InboxCaptureAttachment?) {
        isSubmitted = true
        submittedFile = attachment
        notice = nil
    }

    /// The capture went through: its text goes. It is told once, by the page or by whoever keeps a closed one.
    func captured() {
        guard isSubmitted else { return }
        isSubmitted = false
        submittedFile = nil
        text = ""
        // Sending cleared the notice, so one that is there tells of a file given since.
        notice = notice ?? .captured
    }

    /// Whether the text is the one of a capture on its way, and nothing is typed into it: until the capture went
    /// through and the text is gone, or until it was refused and the text is there to be sent again.
    func isLocked(by state: InboxCaptureState) -> Bool {
        state.sending || wentThrough(in: state)
    }

    /// Whether the capture went through and `captured()` was not told yet.
    func wentThrough(in state: InboxCaptureState) -> Bool {
        isSubmitted && !state.sending && state.failure == nil
    }

    /// Reads `file` and attaches it to `capture`, also when the page closes meanwhile. The file given last counts,
    /// however long each of them takes to read.
    func read(_ file: CaptureFileReading, to capture: InboxCaptureStore) {
        // What went wrong with a file stays while others are read, whatever becomes of them.
        if !isReading { notice = nil }
        readings += 1
        reading = Task { [reading] in
            let result = await file.result()
            await reading?.value
            readings -= 1
            guard !isStopped else { return }
            switch result {
            case .success(let read):
                if file.isOneOfMany, !hasProblem { notice = .oneFile }
                attach(read, to: capture)
            case .failure(let problem): notice = .problem(problem)
            }
            focusRequests += 1
        }
    }

    /// Gives up the files that are read or wait: the session they belong to ended.
    func stop() {
        isStopped = true
        waitingFile = nil
    }
}
