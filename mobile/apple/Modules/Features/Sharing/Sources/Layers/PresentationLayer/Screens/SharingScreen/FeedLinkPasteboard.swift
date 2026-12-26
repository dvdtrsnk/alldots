import SwiftUI

/// Puts the address of a calendar feed link on the system pasteboard, which SwiftUI has no API to write: UIKit's
/// pasteboard on iOS and AppKit's on macOS, both reached through `import SwiftUI`.
@MainActor
enum FeedLinkPasteboard {

    static func copy(_ address: String) {
        #if os(iOS)
        UIPasteboard.general.string = address
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address, forType: .string)
        #endif
    }
}
