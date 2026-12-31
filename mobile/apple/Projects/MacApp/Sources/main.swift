import AppKit

// The app runs on AppKit's own life cycle rather than a SwiftUI `App`: its windows have tabs, a layout and a menu bar
// that SwiftUI's scenes do not offer, and SwiftUI draws everything inside them.
let application = MacApplication.shared
let delegate = MacAppDelegate()
application.delegate = delegate
application.run()
