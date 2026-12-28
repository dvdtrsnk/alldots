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
        case .finance: String(localized: "modules.finance.name", bundle: .module)
        case .habits: String(localized: "modules.habits.name", bundle: .module)
        case .appBlocking: String(localized: "modules.appBlocking.name", bundle: .module)
        }
    }

    /// The localized one-line description of what the app module is for.
    var summary: String {
        switch self {
        case .books: String(localized: "modules.books.description", bundle: .module)
        case .movies: String(localized: "modules.movies.description", bundle: .module)
        case .recipes: String(localized: "modules.recipes.description", bundle: .module)
        case .transcripts: String(localized: "modules.transcripts.description", bundle: .module)
        case .finance: String(localized: "modules.finance.description", bundle: .module)
        case .habits: String(localized: "modules.habits.description", bundle: .module)
        case .appBlocking: String(localized: "modules.appBlocking.description", bundle: .module)
        }
    }

    /// The SF Symbol of the app module: the one `OverviewSymbols` falls back to for the collections it owns, or the
    /// symbol of its Overview row when it owns none.
    var symbol: String {
        switch self {
        case .books: "books.vertical"
        case .movies: "film"
        case .recipes: "fork.knife"
        case .transcripts: "waveform"
        case .finance: "creditcard"
        case .habits: "flame"
        case .appBlocking: "hand.raised.fill"
        }
    }

    var tileColor: Color {
        switch self {
        case .books: .brown
        case .movies: .indigo
        case .recipes: .orange
        case .transcripts: .teal
        case .finance: .green
        case .habits: .red
        case .appBlocking: .purple
        }
    }

    /// The last part of the accessibility identifier of the app module's switch.
    var identifier: String {
        switch self {
        case .books: "books"
        case .movies: "movies"
        case .recipes: "recipes"
        case .transcripts: "transcripts"
        case .finance: "finance"
        case .habits: "habits"
        case .appBlocking: "appBlocking"
        }
    }
}
