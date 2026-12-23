import MacKit
import SwiftUI

/// A titled group of settings on one surface, with an explanation under it.
struct SleepGroup<Content: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey?
    let footer: LocalizedStringKey?
    let content: Content

    // MARK: - Init
    init(_ title: LocalizedStringKey? = nil, footer: LocalizedStringKey? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.content = content()
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { SleepHeader(title) }
            VStack(spacing: 0) {
                Group(subviews: content) { rows in
                    ForEach(rows) { row in
                        if row.id != rows.first?.id { Divider().padding(.leading, 46) }
                        row
                    }
                }
            }
            .sleepCard()
            if let footer {
                Text(footer, bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
        }
    }
}

/// The heading of a part of the page.
struct SleepHeader: View {

    let title: LocalizedStringKey

    init(_ title: LocalizedStringKey) { self.title = title }

    var body: some View {
        Text(title, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Row
/// One setting: a colored symbol, what it is, and its control at the trailing edge.
struct SleepRow<Control: View>: View {

    // MARK: - Dependencies
    let symbol: String
    let tint: Color
    let title: Text
    let subtitle: Text?
    let control: Control

    // MARK: - Init
    init(
        symbol: String,
        tint: Color,
        title: Text,
        subtitle: Text? = nil,
        @ViewBuilder control: () -> Control = { EmptyView() }
    ) {
        self.symbol = symbol
        self.tint = tint
        self.title = title
        self.subtitle = subtitle
        self.control = control()
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 24, height: 24)
                .background(tint.gradient, in: .rect(cornerRadius: 6))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                title.font(MacTypography.body)
                if let subtitle {
                    subtitle
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 12)
            control.labelsHidden().toggleStyle(.switch).controlSize(.small)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .frame(minHeight: 44)
    }
}

// MARK: - Card
extension View {

    /// The surface of a group on the sleep pages.
    func sleepCard() -> some View {
        background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium).strokeBorder(MacColors.separator, lineWidth: 1)
            }
    }
}
