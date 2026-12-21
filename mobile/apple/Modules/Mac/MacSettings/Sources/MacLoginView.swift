import CoreKit
import MacKit
import SwiftUI

/// The sign-in form, which fills the window while nobody is signed in.
public struct MacLoginView: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory

    // MARK: - Init
    public init(models: any ScreenModelFactory) {
        self.models = models
    }

    // MARK: - Body
    public var body: some View {
        MacStatusView(.loading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.login)
    }
}

/// The form of a password-reset link, in a sheet over the window: `token` is set at `serverUrl`, the link's server.
public struct MacPasswordResetView: View {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    private let serverUrl: String
    private let token: String

    // MARK: - Init
    public init(models: any ScreenModelFactory, serverUrl: String, token: String) {
        self.models = models
        self.serverUrl = serverUrl
        self.token = token
    }

    // MARK: - Body
    public var body: some View {
        MacStatusView(.loading).frame(width: 380, height: 240)
    }
}
