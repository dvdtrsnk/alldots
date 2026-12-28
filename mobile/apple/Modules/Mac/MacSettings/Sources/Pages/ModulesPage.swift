import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The app modules the person uses, a switch for each. Switching one on applies at once; switching one off asks first
/// and says that its data stays and is only hidden.
struct ModulesPage: View {

    // MARK: - Dependencies
    @ObservedObject var store: ScreenStore<
        AppModulesSettingsState, AppModulesSettingsAction, AppModulesSettingsEffect
    >
    let open: (MacSettingsPage) -> Void
    /// The app module the person asked to switch off and has not confirmed yet.
    @State private var turningOff: AppModuleKey?

    // MARK: - Body
    var body: some View {
        content
            .confirmationDialog(
                Text(verbatim: SettingsWords.text("modules.off.title", turningOff?.name ?? "")),
                isPresented: Binding(get: { turningOff != nil }, set: { if !$0 { turningOff = nil } }),
                titleVisibility: .visible,
                presenting: turningOff
            ) { key in
                Button { store.send(.toggle(key, enabled: false), keepingWhile: \.saving) } label: {
                    Text("modules.off.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.moduleConfirmOff)
            } message: { _ in
                Text("modules.off.message", bundle: .module)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.modules)
    }

    // MARK: - Subviews
    @ViewBuilder private var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(store.state.failure) { store.send(.retry) })
        case .content:
            SettingsForm {
                Section {
                    ForEach(store.state.modules, id: \.key, content: row)
                } footer: {
                    SettingsFooter("modules.hint")
                }
            }
        }
    }

    private func row(_ module: AppModuleSwitch) -> some View {
        HStack(spacing: 11) {
            AppIconTile(symbol: module.key.symbol, tint: module.key.tint, size: 26)
            SettingsLabel(Text(verbatim: module.key.name), detail: Text(verbatim: module.key.summary))
            Spacer(minLength: 12)
            if module.key == .appBlocking, module.enabled {
                Button { open(.appBlocking) } label: { Text("modules.open", bundle: .module) }
                    .accessibilityIdentifier(MacSettingsIdentifiers.moduleOpenPrefix + module.key.identifier)
            }
            Toggle(isOn: Binding(get: { module.enabled }, set: { set(module.key, $0) })) {
                Text(verbatim: module.key.name)
            }
            .labelsHidden()
            .accessibilityIdentifier(MacSettingsIdentifiers.moduleSwitchPrefix + module.key.identifier)
        }
    }

    private func set(_ key: AppModuleKey, _ enabled: Bool) {
        if enabled { store.send(.toggle(key, enabled: true), keepingWhile: \.saving) } else { turningOff = key }
    }
}

// MARK: - Presentation
extension AppModuleKey {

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

    var tint: Color {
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

// MARK: - Preview
#Preview {
    ModulesPage(
        store: ScreenStore(ScriptedAppModulesSettingsScreenModel(state: AppModulesSettingsState(
            phase: .content, modules: AppModuleKey.allCases.map { AppModuleSwitch(key: $0, enabled: $0 != .movies) }
        ))),
        open: { _ in }
    )
    .frame(width: 600, height: 520)
}
