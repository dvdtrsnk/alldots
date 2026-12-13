import SwiftUI

/// Puts a trigger's code on the system pasteboard, which SwiftUI has no API to write: UIKit's pasteboard on iOS and
/// AppKit's on macOS, both reached through `import SwiftUI`.
@MainActor
enum TriggerCodePasteboard {

    static func copy(_ code: String) {
        #if os(iOS)
        UIPasteboard.general.string = code
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(code, forType: .string)
        #endif
    }
}
