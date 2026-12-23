import MacKit
import SwiftUI

/// The scroll of a page of Semp to read: a centred column, narrower margins in a panel at the side.
struct SempPageScroll<Content: View>: View {

    // MARK: - Dependencies
    /// The row the keyboard is on, which stays in sight.
    var cursor: String?
    @ViewBuilder let content: Content
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Body
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                content
                    .frame(maxWidth: 680, alignment: .leading)
                    .padding(.horizontal, placement == .tab ? MacMetrics.readingMargin : 18)
                    .padding(.top, placement == .tab ? 20 : 12)
                    .padding(.bottom, 48)
                    .frame(maxWidth: .infinity)
                    // A click beside a field ends the writing in it.
                    .background {
                        Color.clear.contentShape(.rect).onTapGesture { NSApp.keyWindow?.makeFirstResponder(nil) }
                    }
            }
            .onChange(of: cursor) { _, id in
                if let id { withAnimation(MacMetrics.animation) { proxy.scrollTo(id) } }
            }
        }
    }
}

/// The path over a page of Semp in a tab, and the icons of the pages under it.
enum SempCrumbs {

    static let approvals = icon("checkmark.shield")
    static let status = icon("waveform.path.ecg")
    static let run = icon("bolt")

    private static func icon(_ symbol: String) -> MacPageIcon {
        MacPageIcon(symbol: symbol, hex: MacDestination.semp().kindIcon.hex)
    }

    static func semp(_ placement: MacPagePlacement) -> [MacCrumb] {
        guard placement == .tab || placement == .window else { return [] }
        let semp = MacDestination.semp()
        return [MacCrumb(semp.kindTitle, icon: semp.kindIcon, destination: semp)]
    }
}

/// A group of rows with its name over it.
struct SempSectionBox<Header: View, Content: View>: View {

    // MARK: - Dependencies
    var footer: Text?
    @ViewBuilder let header: Header
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            header.font(MacTypography.groupHeader).foregroundStyle(.secondary).padding(.horizontal, 2)
            VStack(alignment: .leading, spacing: 0) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .sempCard()
            if let footer {
                footer
                    .font(MacTypography.caption)
                    .foregroundStyle(.tertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 2)
            }
        }
    }
}

/// The hairline between two rows of a box.
struct SempRowDivider: View {

    var body: some View { Divider().opacity(0.7).padding(.leading, 14) }
}

/// A name and a value on one line.
struct SempFactRow: View {

    // MARK: - Dependencies
    let label: LocalizedStringKey
    let value: String

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Text(label, bundle: .module).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            Text(verbatim: value).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .accessibilityElement(children: .combine)
    }
}
