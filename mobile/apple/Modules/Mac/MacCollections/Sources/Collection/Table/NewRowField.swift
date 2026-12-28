import DesignSystem
import MacKit
import SwiftUI

/// The last row of the table: a click or typing into it adds an item by its name, and Return leaves the field ready
/// for the next one.
struct NewRowField: View {

    // MARK: - Dependencies
    let isCreating: Bool
    /// The name of an item that was refused, which comes back into the field.
    let refused: String
    let create: (String) -> Void
    @State private var name = ""
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).foregroundStyle(.tertiary)
                .accessibilityHidden(true)
            TextField(text: $name, prompt: Text("collection.new", bundle: .module)) {
                Text("collection.new", bundle: .module)
            }
            .textFieldStyle(.plain)
            .font(MacTypography.body)
            .focused($isFocused)
            .holdsScreen(isFocused)
            .onSubmit(submit)
            .onEscape(isEnabled: isFocused) {
                name = ""
                isFocused = false
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.newRow)
            if isCreating { ProgressView().controlSize(.mini) }
        }
        .padding(.horizontal, TableMetrics.cellPadding + 4)
        .frame(width: 420, height: TableMetrics.rowHeight)
        .background(
            Color.primary.opacity(isInviting ? MacMetrics.Fill.hover : 0),
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .onHover { isHovering = $0 }
        .onChange(of: refused, initial: true) { _, refused in if name.isEmpty { name = refused } }
    }

    private var isInviting: Bool { isHovering && !isFocused }

    private func submit() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isCreating else { return }
        create(trimmed)
        name = ""
        isFocused = true
    }
}
