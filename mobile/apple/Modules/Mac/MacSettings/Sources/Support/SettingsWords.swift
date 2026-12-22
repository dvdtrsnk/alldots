import CoreKit
import Foundation

/// The copy of the area with values put into it.
enum SettingsWords {

    static func text(_ key: String.LocalizationValue, _ values: any CVarArg...) -> String {
        String(format: String(localized: key, bundle: .module), locale: .current, arguments: values)
    }
}
