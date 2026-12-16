import CoreKit
import DesignSystem
import SwiftUI

/// The hidden debug menu of the sign-in form: which deployment the app signs in to. Picking the other one signs the
/// session out and keeps the choice for the next launches. The sheet closes itself.
struct ServerEnvironmentScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ServerEnvironmentViewModel
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> ServerEnvironmentViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                ServerEnvironmentRows(viewModel: viewModel)
            }
            .formStyle(.grouped)
            .navigationTitle(Text("serverEnvironment.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Text("serverEnvironment.done", bundle: .module) }
                        .disabled(viewModel.state.isSwitching)
                        .accessibilityIdentifier(AuthIdentifiers.serverEnvironmentDone)
                }
            }
        }
        .interactiveDismissDisabled(viewModel.state.isSwitching)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AuthIdentifiers.serverEnvironmentScreen)
        .task { await viewModel.observe() }
    }
}

// MARK: - Rows
/// The section of deployments, which the sign-in form's sheet and the in-app debug menu both show.
struct ServerEnvironmentRows: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: ServerEnvironmentViewModel

    // MARK: - Body
    var body: some View {
        Section {
            ForEach(ServerEnvironment.offered(), id: \.self) { environment in
                row(environment)
            }
        } header: {
            Text("serverEnvironment.section", bundle: .module)
        } footer: {
            Text("serverEnvironment.footer", bundle: .module)
        }
    }
}

// MARK: - Subviews
private extension ServerEnvironmentRows {

    func row(_ environment: ServerEnvironment) -> some View {
        let selected = viewModel.state.selected == environment
        return Button { viewModel.select(environment) } label: {
            HStack {
                Text(environment.title, bundle: .module).foregroundStyle(.primary)
                Spacer()
                if selected {
                    if viewModel.state.isSwitching {
                        ProgressView()
                    } else {
                        Image(systemName: "checkmark").foregroundStyle(Theme.Colors.brand)
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .listRowButton()
        .disabled(viewModel.state.isSwitching)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(environment.identifier)
    }
}

// MARK: - Preview
#Preview("Production") {
    ServerEnvironmentScreen(
        viewModel: ServerEnvironmentViewModel(
            model: ScriptedServerEnvironmentScreenModel(state: .init(selected: .production, isSwitching: false))
        )
    )
}

#Preview("Switching") {
    ServerEnvironmentScreen(
        viewModel: ServerEnvironmentViewModel(
            model: ScriptedServerEnvironmentScreenModel(state: .init(selected: .development, isSwitching: true))
        )
    )
}

// MARK: - Section
/// The deployments as a section of a form of the host app, which owns the model for as long as it shows.
struct ServerEnvironmentSection: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ServerEnvironmentViewModel

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> ServerEnvironmentViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        ServerEnvironmentRows(viewModel: viewModel)
            .task { await viewModel.observe() }
    }
}
