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

    // MARK: - Properties
    private var submitted = ""

    // MARK: - Methods
    /// Whether there is anything to send, with the file `attachment`.
    func isEmpty(with attachment: InboxCaptureAttachment?) -> Bool {
        attachment == nil && waitingFile == nil && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func submit() {
        submitted = text
        notice = nil
    }

    /// The capture went through: what is left of its text goes, and what was typed since, also in the middle, stays.
    func captured() {
        let start = zip(text, submitted).prefix { $0 == $1 }.count
        let end = zip(text.reversed(), submitted.reversed()).prefix { $0 == $1 }.count
        let kept = min(end, min(text.count, submitted.count) - start)
        text = String(text.dropFirst(start).dropLast(kept))
        submitted = ""
        notice = .captured
    }
}
