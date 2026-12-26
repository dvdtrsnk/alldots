import SwiftUI

/// What VoiceOver reads for a row that names a project: the name, then "shared project" for the root of a shared one.
enum SharedProjectLabel {

    static func text(_ name: String, isShared: Bool) -> Text {
        guard isShared else { return Text(verbatim: name) }
        let format = String(localized: "project.shared.label", bundle: .module)
        return Text(verbatim: String(format: format, locale: .current, name))
    }
}
