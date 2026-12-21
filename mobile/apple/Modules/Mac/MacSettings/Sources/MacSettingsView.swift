import CoreKit
import MacKit
import SwiftUI

/// The content of the Settings window: the pages in a sidebar and the selected one beside it. The app owns the window
/// and `selection`, so that a link anywhere in the app can open a page of it.
public struct MacSettingsView: View {

    // MARK: - Dependencies
    @Binding private var selection: MacSettingsPage
    private let models: any ScreenModelFactory

    // MARK: - Init
    public init(selection: Binding<MacSettingsPage>, models: any ScreenModelFactory) {
        _selection = selection
        self.models = models
    }

    // MARK: - Body
    public var body: some View {
        MacSettingsPages.view(for: .settings(selection), models: models)
            .id(selection)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.window)
    }
}
