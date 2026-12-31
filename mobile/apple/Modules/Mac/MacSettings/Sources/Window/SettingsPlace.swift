import CoreKit
import MacKit
import SwiftUI

/// A row of the sidebar of the Settings window: a page with its name and its tile.
struct SettingsPlace: Identifiable, Equatable {

    // MARK: - Properties
    let page: MacSettingsPage
    let title: String
    let symbol: String
    let tint: Color
    var id: MacSettingsPage { page }

    // MARK: - Groups
    /// The rows under the person, in groups. App blocking has a page while its app module is on.
    static func groups(appBlocking: Bool) -> [[SettingsPlace]] {
        [
            [place(.internetAccounts), place(.calendars), place(.projectInvitations)],
            [place(.notifications), place(.appearance), place(.shortcuts), place(.modules)]
                + (appBlocking ? [place(.appBlocking)] : []),
            [place(.semp), place(.aiUsage)],
            [place(.devices), place(.trash)],
            [place(.about)]
        ]
    }

    static func place(_ page: MacSettingsPage) -> SettingsPlace {
        let (symbol, tint): (String, Color) = switch page {
        case .profile: ("person.fill", .gray)
        case .internetAccounts, .internetAccount: ("at", .blue)
        case .calendars: ("calendar", .red)
        case .projectInvitations: ("person.2.fill", .orange)
        case .notifications: ("bell.fill", .red)
        case .appearance: ("paintpalette.fill", .pink)
        case .shortcuts: ("keyboard.fill", .gray)
        case .modules: ("square.grid.2x2.fill", .green)
        case .devices: ("laptopcomputer.and.iphone", .teal)
        case .aiUsage: ("chart.bar.fill", .purple)
        case .semp: ("sparkles", .indigo)
        case .appBlocking: ("hand.raised.fill", .purple)
        case .trash: ("trash.fill", .gray)
        case .about: ("info", .gray)
        }
        return SettingsPlace(page: page, title: page.title, symbol: symbol, tint: tint)
    }
}

// MARK: - Page
extension MacSettingsPage {

    var title: String {
        switch self {
        case .profile: String(localized: "profile.title", bundle: .module)
        case .internetAccounts, .internetAccount: String(localized: "internetAccounts.title", bundle: .module)
        case .calendars: String(localized: "calendars.title", bundle: .module)
        case .projectInvitations: String(localized: "projectInvitations.title", bundle: .module)
        case .notifications: String(localized: "notifications.title", bundle: .module)
        case .appearance: String(localized: "appearance.title", bundle: .module)
        case .shortcuts: String(localized: "shortcuts.title", bundle: .module)
        case .modules: String(localized: "modules.title", bundle: .module)
        case .devices: String(localized: "devices.title", bundle: .module)
        case .aiUsage: String(localized: "usage.title", bundle: .module)
        case .semp: String(localized: "settings.semp", bundle: .module)
        case .appBlocking: String(localized: "appBlocking.title", bundle: .module)
        case .trash: String(localized: "trash.title", bundle: .module)
        case .about: String(localized: "settings.about", bundle: .module)
        }
    }

    /// The page the row of the sidebar shows for this one: an account belongs to the accounts.
    var row: MacSettingsPage {
        if case .internetAccount = self { return .internetAccounts }
        return self
    }

    /// The last part of the accessibility identifier of the row.
    var identifier: String {
        switch self {
        case .profile: "profile"
        case .internetAccounts, .internetAccount: "internetAccounts"
        case .calendars: "calendars"
        case .projectInvitations: "projectInvitations"
        case .notifications: "notifications"
        case .appearance: "appearance"
        case .shortcuts: "shortcuts"
        case .modules: "modules"
        case .devices: "devices"
        case .aiUsage: "aiUsage"
        case .semp: "semp"
        case .appBlocking: "appBlocking"
        case .trash: "trash"
        case .about: "about"
        }
    }
}
