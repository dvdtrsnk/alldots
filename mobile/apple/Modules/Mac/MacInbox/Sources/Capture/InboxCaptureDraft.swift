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
    @Published var text = "" {
        didSet { follow(oldValue) }
    }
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

    // MARK: - Properties
    /// For each character of `text` whether it is one of the capture that was sent last; empty when none was.
    private var isSent: [Bool] = []
    /// How many characters the capture that was sent last has.
    private var sentCount = 0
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
        sentCount = text.count
        isSent = Array(repeating: true, count: sentCount)
        submittedFile = attachment
        notice = nil
    }

    /// The capture went through: its text goes, and what was typed into it or after it since stays. A text that
    /// replaced it, or a part of it, meanwhile is a new one and stays whole.
    func captured() {
        let typed = String(zip(text, isSent).filter { !$0.1 }.map(\.0))
        let isWhole = isSent.count { $0 } == sentCount
        let hadText = sentCount > 0
        // The text that is left is followed no more.
        isSent = []
        sentCount = 0
        if hadText, isWhole || typed.isEmpty { text = typed }
        submittedFile = nil
        // Sending cleared the notice, so one that is there tells of a file given since.
        notice = notice ?? .captured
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

    // MARK: - Private
    /// Keeps `isSent` true to `text`, which was `old`. The field tells only the new text, so what was changed is what
    /// the two do not share at their ends.
    private func follow(_ old: String) {
        guard sentCount > 0, text != old else { return }
        let start = zip(old, text).prefix { $0 == $1 }.count
        let shared = zip(old.reversed(), text.reversed()).prefix { $0 == $1 }.count
        let end = min(shared, min(old.count, text.count) - start)
        let removed = start..<(old.count - end)
        let inserted = text.count - start - end
        // Several characters at once before the end of what was sent may as well be a text pasted over all of it.
        let isReplaced = inserted > 0 && isSent[removed].contains(true)
            || inserted > 1 && isSent[start...].contains(true)
        if isReplaced {
            isSent = Array(repeating: false, count: text.count)
        } else {
            isSent.replaceSubrange(removed, with: Array(repeating: false, count: inserted))
        }
    }
}
