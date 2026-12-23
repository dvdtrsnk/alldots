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
    /// The file of the capture that was sent last, until it goes through or the person takes the file off.
    var submittedFile: InboxCaptureAttachment?

    // MARK: - Methods
    /// Whether there is anything to send, with the file `attachment`.
    func isEmpty(with attachment: InboxCaptureAttachment?) -> Bool {
        attachment == nil && waitingFile == nil && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func submit(with attachment: InboxCaptureAttachment?) {
        submitted = text
        submittedFile = attachment
        notice = nil
    }

    /// The capture went through: its text goes, and what was typed into it or after it since stays. A text that
    /// replaced it meanwhile is a new one and stays whole.
    func captured() {
        if let sent = text.range(of: submitted) {
            text.removeSubrange(sent)
        } else {
            text = remainder
        }
        submitted = ""
        submittedFile = nil
        notice = .captured
    }

    // MARK: - Private
    /// The text without what is left of the submitted one, when that was changed in one place only.
    private var remainder: String {
        let start = zip(text, submitted).prefix { $0 == $1 }.count
        let end = zip(text.reversed(), submitted.reversed()).prefix { $0 == $1 }.count
        let shorter = min(text.count, submitted.count)
        return start + end >= shorter ? String(text.dropFirst(start).dropLast(shorter - start)) : text
    }
}
