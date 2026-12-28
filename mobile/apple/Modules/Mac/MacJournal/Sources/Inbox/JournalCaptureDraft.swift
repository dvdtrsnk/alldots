import Combine

/// What the person is writing into today's Inbox and what is told about it. It outlives the page of today, which is
/// made again when the person turns away and back.
@MainActor
final class JournalCaptureDraft: ObservableObject {

    // MARK: - Notice
    enum Notice: Equatable {

        /// Several files were dropped at once; a capture takes one.
        case oneFile
        case problem(CaptureFileProblem)
    }

    // MARK: - Published Properties
    @Published var text = ""
    @Published var notice: Notice?

    // MARK: - Properties
    /// The text of the capture being sent, which has left the field.
    private(set) var submitted = ""
    /// A file picked while a capture is being sent, whose end clears the attachment: it waits for that end.
    var heldFile: CaptureFile?

    // MARK: - Methods
    /// Takes the text out of the field to be sent, so that what is typed meanwhile is the next capture.
    func submit() -> String {
        submitted = text
        text = ""
        return submitted
    }

    /// The capture went through.
    func captured() { submitted = "" }

    /// The capture did not go through: its text is back in the field, before what was typed since.
    func refused() {
        text = [submitted, text].filter { !$0.isEmpty }.joined(separator: "\n")
        submitted = ""
    }
}
