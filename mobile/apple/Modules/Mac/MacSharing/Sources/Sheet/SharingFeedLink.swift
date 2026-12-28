import AppKit
import CoreKit
import MacKit
import SwiftUI

/// The person's own link to the project's events in another calendar app: whether there is one, making, replacing and
/// revoking it, and the address of a link just made.
struct SharingFeedLink: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        let state = session.state
        Section {
            status
            if let address = state.feedLinkUrl {
                Text(verbatim: address)
                    .font(.callout.monospaced())
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                    .accessibilityIdentifier(MacSharingIdentifiers.feedUrl)
                HStack(spacing: 8) {
                    Button { copy(address) } label: { Text("sharing.feed.copy", bundle: .module) }
                        .accessibilityIdentifier(MacSharingIdentifiers.feedCopy)
                    if let subscribe = Self.subscription(to: address) {
                        Button { openURL(subscribe) } label: { Text("sharing.feed.subscribe", bundle: .module) }
                            .accessibilityIdentifier(MacSharingIdentifiers.feedSubscribe)
                    }
                }
            }
            HStack(spacing: 8) {
                if state.feedLinkActive {
                    Button { session.ask(.replaceFeedLink) } label: { Text("sharing.feed.replace", bundle: .module) }
                        .accessibilityIdentifier(MacSharingIdentifiers.feedReplace)
                    Button(role: .destructive) { session.ask(.revokeFeedLink) } label: {
                        Text("sharing.feed.revoke", bundle: .module)
                    }
                    .accessibilityIdentifier(MacSharingIdentifiers.feedRevoke)
                } else {
                    Button { session.send(.createFeedLink) } label: { Text("sharing.feed.create", bundle: .module) }
                        .accessibilityIdentifier(MacSharingIdentifiers.feedCreate)
                }
            }
        } header: {
            Text("sharing.feed", bundle: .module)
        } footer: {
            if state.feedLinkUrl != nil {
                Text("sharing.feed.once", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

// MARK: - Subviews
private extension SharingFeedLink {

    var status: some View {
        Group {
            if let since = Self.since(session.state) {
                Text(String(
                    format: String(localized: "sharing.feed.active", bundle: .module),
                    since.formatted(date: .abbreviated, time: .shortened)
                ))
            } else if session.state.feedLinkActive {
                Text("sharing.feed.activeUnknown", bundle: .module)
            } else {
                Text("sharing.feed.inactive", bundle: .module)
            }
        }
        .foregroundStyle(.secondary)
        .accessibilityIdentifier(MacSharingIdentifiers.feedStatus)
    }

    func copy(_ address: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address, forType: .string)
    }
}

// MARK: - Link
extension SharingFeedLink {

    /// When the person's active link was made; nil without a link or with a time that cannot be read.
    static func since(_ state: ProjectSharingState) -> Date? {
        guard state.feedLinkActive, let created = state.feedLinkCreatedAt else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: created) ?? ISO8601DateFormatter().date(from: created)
    }

    /// The address with the `webcal` scheme, which a calendar app subscribes to.
    static func subscription(to address: String) -> URL? {
        guard var components = URLComponents(string: address) else { return nil }
        components.scheme = "webcal"
        return components.url
    }
}
