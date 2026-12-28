import Foundation

/// What the diary says when the events of some shared projects could not be read.
enum JournalUnavailableEvents {

    /// The sentence that names the projects; nil when every one was read. `bundle` and `locale` are those of the text.
    static func text(_ projects: [String], bundle: Bundle = .module, locale: Locale = .current) -> String? {
        guard !projects.isEmpty else { return nil }
        let format = String(localized: "journal.events.unavailable", bundle: bundle, locale: locale)
        let names = projects.formatted(.list(type: .and).locale(locale))
        return String(format: format, locale: locale, names)
    }
}
