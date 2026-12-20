import CoreKit
import DesignSystem
import SwiftUI

/// The member's own calendar feed link, which every member of a space has whatever their role: whether it is active
/// and since when, making, replacing and revoking it, and the address of a link just made with Copy and Subscribe in
/// Calendar. `replace` and `revoke` ask the person to confirm first.
struct SpaceCalendarFeedSection: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SpaceSettingsViewModel
    let replace: () -> Void
    let revoke: () -> Void

    // MARK: - Body
    var body: some View {
        Section {
            status
            if let address = viewModel.state.feedLinkUrl {
                Text(verbatim: address)
                    .font(.footnote.monospaced())
                    .textSelection(.enabled)
                    .accessibilityIdentifier(SpacesIdentifiers.settingsFeedUrl)
                Button { viewModel.copyFeedLink() } label: { Text("spaceSettings.feed.copy", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsFeedCopy)
                if let subscribe = viewModel.feedLinkSubscribeUrl {
                    Link(destination: subscribe) { Text("spaceSettings.feed.subscribe", bundle: .module) }
                        .accessibilityIdentifier(SpacesIdentifiers.settingsFeedSubscribe)
                }
            }
            if viewModel.state.feedLinkActive {
                Button { replace() } label: { Text("spaceSettings.feed.replace", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsFeedReplace)
                Button(role: .destructive) { revoke() } label: {
                    Text("spaceSettings.feed.revoke", bundle: .module)
                }
                .accessibilityIdentifier(SpacesIdentifiers.settingsFeedRevoke)
            } else {
                Button { viewModel.createFeedLink() } label: { Text("spaceSettings.feed.create", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsFeedCreate)
            }
        } header: {
            Text("spaceSettings.feed", bundle: .module)
        } footer: {
            if viewModel.state.feedLinkUrl != nil {
                Text("spaceSettings.feed.once", bundle: .module)
            }
        }
    }
}

// MARK: - Subviews
private extension SpaceCalendarFeedSection {

    var status: some View {
        Group {
            if let since = viewModel.feedLinkSince {
                Text(
                    String(
                        format: String(localized: "spaceSettings.feed.active", bundle: .module),
                        locale: .current,
                        since.formatted(date: .abbreviated, time: .shortened)
                    )
                )
            } else if viewModel.state.feedLinkActive {
                Text("spaceSettings.feed.activeUnknown", bundle: .module)
            } else {
                Text("spaceSettings.feed.inactive", bundle: .module)
            }
        }
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityIdentifier(SpacesIdentifiers.settingsFeedStatus)
    }
}
