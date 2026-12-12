import CoreKit

// MARK: - Symbol
extension SempStatusState {

    /// The SF Symbol of the category of `issue`. A transcription problem has the waveform of Transcripts only while
    /// that app module is switched on, and the symbol of a category the app does not know otherwise.
    func symbol(of issue: SempIssue) -> String {
        switch issue.category {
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
