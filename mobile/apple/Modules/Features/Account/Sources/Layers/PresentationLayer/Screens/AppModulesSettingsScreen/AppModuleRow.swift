import CoreKit
import DesignSystem
import SwiftUI

/// One app module with its icon, name, one-line description and a switch. The switch only reports what the person
/// did: the shared ViewModel owns the value, so a change that did not go through shows the old value again.
struct AppModuleRow: View {

    // MARK: - Dependencies
    let module: AppModuleSwitch
    var confirmationTransition: Namespace.ID?
    var isConfirming = false
    let onChange: (Bool) -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.medium) {
            HStack(spacing: Theme.Spacing.medium) {
                Image(systemName: module.key.symbol)
                    .font(.callout)
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(module.key.tileColor, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: module.key.name)
                    Text(verbatim: module.key.summary)
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            }
            Spacer(minLength: Theme.Spacing.small)
            if isConfirming {
                toggle.hidden()
            } else {
                toggle
                    .modifier(ModuleConfirmationGeometry(id: module.key.identifier, namespace: confirmationTransition))
            }
        }
    }

    private var toggle: some View {
        Toggle(isOn: Binding(get: { module.enabled }, set: onChange)) {
            Text(verbatim: module.key.name)
        }
        .labelsHidden()
        .accessibilityIdentifier(AccountIdentifiers.modulesSwitchPrefix + module.key.identifier)
    }
}

// MARK: - Preview
#Preview {
    Form {
        AppModuleRow(module: AppModuleSwitch(key: .books, enabled: true), onChange: { _ in })
        AppModuleRow(module: AppModuleSwitch(key: .movies, enabled: false), onChange: { _ in })
    }
    .formStyle(.grouped)
}
