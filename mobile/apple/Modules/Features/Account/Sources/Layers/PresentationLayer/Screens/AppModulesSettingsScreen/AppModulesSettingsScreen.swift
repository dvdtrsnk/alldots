import CoreKit
import DesignSystem
import SwiftUI

/// The app modules the person uses: a switch for each. Switching one on applies at once; switching one off asks
/// first and says that its data stays and is only hidden. A change that did not go through is taken back by the shared
/// ViewModel and told here.
struct AppModulesSettingsScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: AppModulesSettingsViewModel

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> AppModulesSettingsViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("modules.title", bundle: .module))
            .inlineNavigationTitle()
            .confirmationDialog(
                Text(verbatim: offTitle),
                isPresented: confirmingOff,
                titleVisibility: .visible,
                actions: {
                    Button { viewModel.confirmOff() } label: { Text("modules.off.confirm", bundle: .module) }
                        .accessibilityIdentifier(AccountIdentifiers.modulesConfirmOff)
                    Button(role: .cancel) { viewModel.cancelOff() } label: {
                        Text("modules.off.cancel", bundle: .module)
                    }
                    .accessibilityIdentifier(AccountIdentifiers.modulesCancelOff)
                },
                message: { Text("modules.off.message", bundle: .module) }
            )
            .alert(
                Text("profile.failed.title", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.failure != nil },
                    set: { if !$0 { viewModel.dismissFailure() } }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: viewModel.failure?.kind))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AccountIdentifiers.modulesScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension AppModulesSettingsScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(message: Text(FailureKind.message(for: viewModel.state.failure)), retry: { viewModel.retry() })
            )
        case .content:
            form
        }
    }

    var form: some View {
        Form {
            Section {
                ForEach(viewModel.state.modules, id: \.key) { module in
                    AppModuleRow(module: module) { viewModel.set(module.key, enabled: $0) }
                }
            }
        }
        .formStyle(.grouped)
    }

    /// Open while the person has been asked to confirm switching an app module off.
    var confirmingOff: Binding<Bool> {
        Binding(
            get: { viewModel.confirmingOff != nil },
            set: { if !$0, viewModel.confirmingOff != nil { viewModel.cancelOff() } }
        )
    }

    var offTitle: String {
        guard let key = viewModel.confirmingOff else { return "" }
        return String(format: String(localized: "modules.off.title", bundle: .module), locale: .current, key.name)
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        AppModulesSettingsScreen(
            viewModel: AppModulesSettingsViewModel(
                model: ScriptedAppModulesSettingsScreenModel(
                    state: AppModulesSettingsState(
                        phase: .content,
                        modules: [
                            AppModuleSwitch(key: .books, enabled: true),
                            AppModuleSwitch(key: .movies, enabled: false),
                            AppModuleSwitch(key: .recipes, enabled: true)
                        ]
                    )
                )
            )
        )
    }
}
