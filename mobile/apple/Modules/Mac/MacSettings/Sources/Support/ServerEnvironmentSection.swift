import CoreKit
import MacKit
import SwiftUI

/// The deployment the app signs in to, a choice for debugging. Picking another one signs the person out, which is asked
/// first where someone is signed in (`signsOut`), and stays for the next launches.
struct ServerEnvironmentSection: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<ServerEnvironmentState, ServerEnvironmentAction, Never>
    private let signsOut: Bool
    @State private var asked: ServerEnvironment?

    // MARK: - Init
    init(models: any ScreenModelFactory, signsOut: Bool) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeServerEnvironment()))
        self.signsOut = signsOut
    }

    // MARK: - Body
    var body: some View {
        Section {
            Picker(selection: Binding(get: { store.state.selected }, set: pick)) {
                ForEach(Self.offered(), id: \.self) { environment in
                    Text(verbatim: environment.name)
                        .tag(environment)
                        .accessibilityIdentifier(MacSettingsIdentifiers.serverPrefix + environment.identifier)
                }
            } label: {
                Text("serverEnvironment.section", bundle: .module)
            }
            .pickerStyle(.radioGroup)
            .disabled(store.state.isSwitching)
        } header: {
            Text("serverEnvironment.title", bundle: .module)
        } footer: {
            SettingsFooter("serverEnvironment.footer")
        }
        .observing(store)
        .confirmationDialog(
            Text(verbatim: SettingsWords.text("serverEnvironment.confirm", asked?.name ?? "")),
            isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } }),
            titleVisibility: .visible,
            presenting: asked
        ) { environment in
            Button(role: .destructive) { MacOpenWork.shared.signOut { store.send(.select(environment)) } } label: {
                Text("serverEnvironment.confirm.switch", bundle: .module)
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.serverConfirm)
        } message: { _ in
            Text("serverEnvironment.footer", bundle: .module)
        }
    }

    // MARK: - Private
    private func pick(_ environment: ServerEnvironment) {
        guard environment != store.state.selected else { return }
        if signsOut { asked = environment } else { store.send(.select(environment)) }
    }

    /// The preview only in a build that has one.
    static func offered(preview: PreviewConfiguration? = .current) -> [ServerEnvironment] {
        ServerEnvironment.allCases.filter { $0 != .preview || preview != nil }
    }
}

// MARK: - Copy
private extension ServerEnvironment {

    var name: String {
        switch self {
        case .production: String(localized: "serverEnvironment.production", bundle: .module)
        case .development: String(localized: "serverEnvironment.development", bundle: .module)
        case .preview: String(localized: "serverEnvironment.preview", bundle: .module)
        }
    }

    var identifier: String {
        switch self {
        case .production: "production"
        case .development: "development"
        case .preview: "preview"
        }
    }
}
