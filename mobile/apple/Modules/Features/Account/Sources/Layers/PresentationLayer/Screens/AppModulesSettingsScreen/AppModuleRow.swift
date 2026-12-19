import CoreKit
import DesignSystem
import SwiftUI

/// One app module with its icon, name, one-line description and a switch. The switch only reports what the person
/// did: the shared ViewModel owns the value, so a change that did not go through shows the old value again. A module
/// with settings of its own passes `onOpen`, and tapping the row anywhere but the switch opens them.
struct AppModuleRow: View {

    // MARK: - Dependencies
    let module: AppModuleSwitch
    let confirmingOff: Binding<Bool>
    let onConfirmOff: () -> Void
    let onChange: (Bool) -> Void
    var onOpen: (() -> Void)?

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.medium) {
            info
            toggle
        }
    }

    @ViewBuilder private var info: some View {
        if let onOpen {
            Button(action: onOpen) {
                label
                    .contentShape(.rect)
            }
                .buttonStyle(.plain)
                .accessibilityIdentifier(AccountIdentifiers.modulesOpenPrefix + module.key.identifier)
        } else {
            label
        }
    }

    private var label: some View {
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
        }
    }

    private var toggle: some View {
        Toggle(isOn: Binding(get: { module.enabled }, set: onChange)) {
            Text(verbatim: module.key.name)
        }
        .labelsHidden()
        .accessibilityIdentifier(AccountIdentifiers.modulesSwitchPrefix + module.key.identifier)
        .confirmationDialog(
            Text(verbatim: offTitle),
            isPresented: confirmingOff,
            titleVisibility: .visible,
            actions: {
                Button(action: onConfirmOff) { Text("modules.off.confirm", bundle: .module) }
                    .accessibilityIdentifier(AccountIdentifiers.modulesConfirmOff)
                Button(role: .cancel) { confirmingOff.wrappedValue = false } label: {
                    Text("modules.off.cancel", bundle: .module)
                }
                .accessibilityIdentifier(AccountIdentifiers.modulesCancelOff)
            },
            message: { Text("modules.off.message", bundle: .module) }
        )
    }

    private var offTitle: String {
        String(format: String(localized: "modules.off.title", bundle: .module), locale: .current, module.key.name)
    }
}

// MARK: - Preview
#Preview {
    Form {
        AppModuleRow(
            module: AppModuleSwitch(key: .books, enabled: true),
            confirmingOff: .constant(false), onConfirmOff: {}, onChange: { _ in }
        )
        AppModuleRow(
            module: AppModuleSwitch(key: .movies, enabled: false),
            confirmingOff: .constant(false), onConfirmOff: {}, onChange: { _ in }
        )
    }
    .formStyle(.grouped)
}
