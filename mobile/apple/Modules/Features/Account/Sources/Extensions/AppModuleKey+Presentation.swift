import CoreKit
import SwiftUI

// MARK: - Presentation
extension AppModuleKey {

    /// The localized name of the app module.
    var name: String {
        switch self {
        case .books: String(localized: "modules.books.name", bundle: .module)
        case .movies: String(localized: "modules.movies.name", bundle: .module)
        case .recipes: String(localized: "modules.recipes.name", bundle: .module)
        case .transcripts: String(localized: "modules.transcripts.name", bundle: .module)
        }
    }

    /// The localized one-line description of what the app module holds.
    var summary: String {
        switch self {
        case .books: String(localized: "modules.books.description", bundle: .module)
        case .movies: String(localized: "modules.movies.description", bundle: .module)
        case .recipes: String(localized: "modules.recipes.description", bundle: .module)
        case .transcripts: String(localized: "modules.transcripts.description", bundle: .module)
        }
    }

    /// The SF Symbol of the app module, the one `OverviewSymbols` falls back to for the collections it owns.
    var symbol: String {
        switch self {
        case .books: "books.vertical"
        case .movies: "film"
        case .recipes: "fork.knife"
        case .transcripts: "waveform"
        }
    }

    var tileColor: Color {
        switch self {
        case .books: .brown
        case .movies: .indigo
        case .recipes: .orange
        case .transcripts: .teal
        }
    }

    /// The last part of the accessibility identifier of the app module's switch.
    var identifier: String {
        switch self {
        case .books: "books"
        case .movies: "movies"
        case .recipes: "recipes"
        case .transcripts: "transcripts"
        }
    }
}
