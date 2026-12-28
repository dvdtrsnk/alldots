import CoreKit
import MacKit
import SwiftUI

/// The hidden debug menu of the sign-in form: which deployment the app signs in to.
struct ServerEnvironmentSheet: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            Form { ServerEnvironmentSection(models: models, signsOut: false) }
                .formStyle(.grouped)
                .scrollContentBackground(.hidden)
                .scrollDisabled(true)
                .fixedSize(horizontal: false, vertical: true)
            Button { dismiss() } label: { Text("serverEnvironment.done", bundle: .module) }
                .keyboardShortcut(.defaultAction)
                .padding([.horizontal, .bottom], 20)
                .accessibilityIdentifier(MacSettingsIdentifiers.serverDone)
        }
        .font(MacTypography.body)
        .frame(width: 380)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.serverSheet)
    }
}
