import CoreKit
import MacKit
import SwiftUI

/// The rows of a settings page in the grouped look of System Settings, in a centred column.
struct SettingsForm<Content: View>: View {

    // MARK: - Dependencies
    @ViewBuilder let content: Content

    // MARK: - State
    @State private var available: CGFloat = 0

    static var width: CGFloat { 680 }

    // MARK: - Body
    var body: some View {
        Form { content }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .macEdgeOnceScrolled()
            // The form's own margin of 20 leaves more room than the header needs under it.
            .contentMargins(.top, -MacMetrics.Spacing.small, for: .scrollContent)
            // The rows keep their column, and the form scrolls at the edge of the window and under its whole header.
            .contentMargins(.horizontal, max((available - Self.width) / 2, 0), for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { available = $0 }
    }
}

/// The name of a row with an explanation under it.
struct SettingsLabel: View {

    // MARK: - Dependencies
    private let title: Text
    private let detail: Text?

    // MARK: - Init
    init(_ title: LocalizedStringKey, detail: LocalizedStringKey? = nil) {
        self.init(Text(title, bundle: .module), detail: detail.map { Text($0, bundle: .module) })
    }

    init(_ title: Text, detail: Text?) {
        self.title = title
        self.detail = detail
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            title
            if let detail {
                detail
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The text under a group of rows.
struct SettingsFooter: View {

    // MARK: - Dependencies
    private let lines: [LocalizedStringKey]
    private let color: Color

    // MARK: - Init
    init(_ lines: LocalizedStringKey..., color: Color = .secondary) {
        self.lines = lines
        self.color = color
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(lines.indices, id: \.self) { Text(lines[$0], bundle: .module) }
        }
        .font(MacTypography.caption)
        .foregroundStyle(color)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A warning in a row, with what to do about it under the title.
struct SettingsNotice: View {

    // MARK: - Dependencies
    let title: Text
    var detail: Text?

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityHidden(true)
            SettingsLabel(title, detail: detail)
        }
    }
}

// MARK: - Failure
extension View {

    /// Tells once that a change did not go through; `failure` is nil while there is nothing to tell.
    func settingsFailure(
        _ title: LocalizedStringKey,
        _ failure: Failed?,
        dismiss: @escaping () -> Void
    ) -> some View {
        settingsFailure(title, message: failure.map { $0.kind.macMessage }, dismiss: dismiss)
    }

    func settingsFailure(
        _ title: LocalizedStringKey,
        message: String?,
        dismiss: @escaping () -> Void
    ) -> some View {
        alert(
            Text(title, bundle: .module),
            isPresented: Binding(get: { message != nil }, set: { if !$0 { dismiss() } })
        ) {
            Button {} label: { Text("common.ok", bundle: .module) }
        } message: {
            Text(verbatim: message ?? "")
        }
    }
}
