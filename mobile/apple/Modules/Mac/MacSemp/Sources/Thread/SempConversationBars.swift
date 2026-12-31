import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The notice of a problem with Semp over the conversation: a click opens the status, the cross puts it away.
struct SempNoticeBar: View {

    // MARK: - Dependencies
    let notice: SempNotice
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        SempBar(
            color: Theme.Colors.sempWaiting,
            open: { send(.open(.status)) },
            close: { send(.dismiss(.notice)) },
            content: {
                Text(verbatim: notice.title).font(MacTypography.bodyStrong)
                // Some problems have no more to say than their title.
                if notice.text.trimmingCharacters(in: .punctuationCharacters) != notice.title {
                    Text(verbatim: notice.text).font(MacTypography.body).foregroundStyle(.secondary).lineLimit(2)
                }
            }
        )
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 4)
        .accessibilityIdentifier(MacSempIdentifiers.notice)
    }
}

/// A bar with a message that can be put away; its symbol has the color of what it is about.
struct SempBar<Content: View>: View {

    // MARK: - Dependencies
    let color: Color
    var open: (() -> Void)?
    let close: () -> Void
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        MacFloatingBar {
            if let open {
                Button(action: open) { message.contentShape(.rect) }.buttonStyle(.plain)
            } else {
                message
            }
            Button(action: close) { Image(systemName: "xmark") }
                .macButton(.rowIcon)
                .macHelp(Text("semp.notice.hide", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.barClose)
        }
        .accessibilityElement(children: .contain)
    }

    private var message: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(color)
            VStack(alignment: .leading, spacing: 1) { content }.fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
    }
}
