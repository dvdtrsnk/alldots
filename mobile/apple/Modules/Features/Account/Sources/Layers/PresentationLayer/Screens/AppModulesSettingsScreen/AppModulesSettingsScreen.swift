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
                    AppModuleRow(
                        module: module,
                        confirmingOff: confirmingOff(module.key),
                        onConfirmOff: viewModel.confirmOff
                    ) { viewModel.set(module.key, enabled: $0) }
                }
            }
        }
        .formStyle(.grouped)
    }

    /// Each native dialog is presented by the switch that requested it.
    func confirmingOff(_ key: AppModuleKey) -> Binding<Bool> {
        Binding(
            get: { viewModel.confirmingOff == key },
            set: { if !$0, viewModel.confirmingOff == key { viewModel.cancelOff() } }
        )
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
