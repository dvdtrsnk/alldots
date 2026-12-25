import CoreKit
import DesignSystem
import SwiftUI

/// The member's own calendar feed link of the project: whether it is active and since when, making, replacing and
/// revoking it, and the address of a link just made with Copy and Subscribe in Calendar.
struct SharingFeedSection: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        Section {
            status
            if let address = viewModel.state.feedLinkUrl {
                Text(verbatim: address)
                    .font(.footnote.monospaced())
                    .textSelection(.enabled)
                    .accessibilityIdentifier(SharingIdentifiers.feedUrl)
                Button { viewModel.copyFeedLink() } label: { Text("sharing.feed.copy", bundle: .module) }
                    .accessibilityIdentifier(SharingIdentifiers.feedCopy)
                if let subscribe = viewModel.feedLinkSubscribeUrl {
                    Link(destination: subscribe) { Text("sharing.feed.subscribe", bundle: .module) }
                        .accessibilityIdentifier(SharingIdentifiers.feedSubscribe)
                }
            }
            if viewModel.state.feedLinkActive {
                Button { viewModel.confirmation = .replaceFeedLink } label: {
                    BusyLabel(title: Text("sharing.feed.replace", bundle: .module), isBusy: viewModel.isBusy(.feed))
                }
                .accessibilityIdentifier(SharingIdentifiers.feedReplace)
                Button(role: .destructive) { viewModel.confirmation = .revokeFeedLink } label: {
                    BusyLabel(
                        title: Text("sharing.feed.revoke", bundle: .module),
                        isBusy: viewModel.isBusy(.feedRevocation)
                    )
                }
                .accessibilityIdentifier(SharingIdentifiers.feedRevoke)
            } else {
                Button { viewModel.createFeedLink() } label: {
                    BusyLabel(title: Text("sharing.feed.create", bundle: .module), isBusy: viewModel.isBusy(.feed))
                }
                .accessibilityIdentifier(SharingIdentifiers.feedCreate)
            }
        } header: {
            Text("sharing.feed", bundle: .module)
        } footer: {
            if viewModel.state.feedLinkUrl != nil {
                Text("sharing.feed.once", bundle: .module)
            } else {
                Text("sharing.feed.footer", bundle: .module)
            }
        }
    }
}

// MARK: - Subviews
private extension SharingFeedSection {

    var status: some View {
        Group {
            if let since = viewModel.feedLinkSince {
                Text(
                    "sharing.feed.active \(since.formatted(date: .abbreviated, time: .shortened))",
                    bundle: .module
                )
            } else if viewModel.state.feedLinkActive {
                Text("sharing.feed.activeUnknown", bundle: .module)
            } else {
                Text("sharing.feed.inactive", bundle: .module)
            }
        }
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityIdentifier(SharingIdentifiers.feedStatus)
    }
}
