import CoreKit

// MARK: - Symbol
extension SempIssue {

    /// The SF Symbol of the problem's category. A transcription problem has the waveform of Transcripts only while that
    /// app module is switched on, and the symbol of a category the app does not know otherwise.
    func symbol(transcriptsEnabled: Bool) -> String {
        switch category {
        case "mail": "envelope"
        case "agents": "bubble.left"
        case "guidance": "doc.text"
        case "automation": "gearshape.2"
        case "transcription" where transcriptsEnabled: "waveform"
        case "backup": "externaldrive"
        default: "exclamationmark.circle"
        }
    }
}
