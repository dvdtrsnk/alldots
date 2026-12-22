import Foundation
import SwiftUI

/// The text of the module's String Catalog for `key`, with its arguments put in.
func mailText(_ key: String.LocalizationValue, _ arguments: any CVarArg...) -> String {
    let text = String(localized: key, bundle: .module)
    return arguments.isEmpty ? text : String(format: text, locale: .current, arguments: arguments)
}

/// The dot between two facts of one line.
let mailSeparator = " \u{00B7} "

// MARK: - Colors
extension Color {

    /// The page behind mail to read, the same colour the web view of a message paints.
    static let mailPaper = Color(nsColor: .textBackgroundColor)
}
