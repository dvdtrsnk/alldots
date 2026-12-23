import CoreKit
import MacKit
@testable import MacShell
import XCTest

// MARK: - Windows
@MainActor
extension XCTestCase {

    func peekPage(_ window: MacWindowModel) throws -> MacPageEntry { try XCTUnwrap(window.activeTab.peek?.current) }

    func window(_ destination: MacDestination) -> MacWindowModel {
        MacWindowModel(shell: nil, destination: destination)
    }

    func pages(_ window: MacWindowModel) -> [MacDestination] { window.tabs.map(\.pages.current.destination) }

    func history(_ window: MacWindowModel) -> [MacDestination] { window.activeTab.pages.entries.map(\.destination) }
}
