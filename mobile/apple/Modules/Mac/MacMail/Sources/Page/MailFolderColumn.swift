import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The mailboxes: the smart boxes with their counts, then every account with its folders. Gmail labels show as folders.
struct MailFolderColumn: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailFoldersStore
    /// How many drafts wait to be sent.
    let drafts: Int
    let place: MailPlace
    /// Shows a list here, or where the modifier keys of the click ask for.
    let show: (MailPlace) -> Void
    let move: ([String], MailThreadMove) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.folders)
    }
}

// MARK: - Subviews
private extension MailFolderColumn {

    @ViewBuilder var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content: list
        }
    }

    var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 1) {
                smart("inbox", "mail.folders.inbox", "tray.full", .inbox, store.state.unreadInbox)
                smart("flagged", "mail.folders.flagged", "flag", .flagged, store.state.flagged)
                smart("semp", "mail.folders.semp", "bubble.left", .sempDrafts, store.state.sempDrafts)
                MailFolderRow(
                    name: mailText("mail.drafts.title"), symbol: "doc", count: drafts, isSelected: place.isDrafts
                ) { show(.drafts) }
                .accessibilityIdentifier(MacMailIdentifiers.smartPrefix + "drafts")
                ForEach(store.state.accounts) { account in
                    MailAccountHeader(account: account) { store.send(.toggleAccount(mailboxId: account.id)) }
                        .padding(.top, 12)
                    if !account.collapsed { folders(of: account) }
                }
                manage
            }
            .padding(MacMetrics.Spacing.small)
        }
        .scrollIndicators(.automatic)
        .macEdgeOnceScrolled()
    }

    func smart(_ id: String, _ title: String.LocalizationValue, _ symbol: String, _ box: MailListBox, _ count: Int)
        -> some View {
        let name = mailText(title)
        let place = MailPlace(start: MailListStart(box: box), title: box == .inbox ? nil : name)
        return row(place, name: name, symbol: symbol, count: count, target: box == .inbox ? .restore : nil)
            .accessibilityIdentifier(MacMailIdentifiers.smartPrefix + id)
    }

    @ViewBuilder
    func folders(of account: MailFolderAccount) -> some View {
        if account.foldersFailed {
            Text("mail.folders.failed", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal, MacMetrics.Spacing.small)
        }
        ForEach(account.folders) { folder in
            row(
                MailPlace(start: MailListStart(mailboxId: account.id, folderId: folder.id), title: folder.name),
                name: folder.name,
                symbol: MailFormatting.folderSymbol(folder.specialPurpose),
                count: folder.unreadCount,
                target: MailThreadMove(folderPurpose: folder.specialPurpose)
            )
            .accessibilityIdentifier(MacMailIdentifiers.folderPrefix + folder.id)
        }
    }

    func row(_ place: MailPlace, name: String, symbol: String, count: Int, target: MailThreadMove?) -> some View {
        MailFolderRow(name: name, symbol: symbol, count: count, isSelected: place == self.place) { show(place) }
            .dropDestination(for: MacSempDrag.self) { drags, _ in
                let threads = drags.compactMap(\.target.mailThreadId)
                guard let target, !threads.isEmpty else { return false }
                move(threads, target)
                return true
            }
            .contextMenu {
                Button { navigator.open(.mail(place.start, title: place.title), .newTab) } label: {
                    Text("mail.open.tab", bundle: .module)
                }
                Button { navigator.open(.mail(place.start, title: place.title), .newWindow) } label: {
                    Text("mail.open.window", bundle: .module)
                }
            }
    }

    var manage: some View {
        VStack(alignment: .leading, spacing: 6) {
            MailFolderRow(name: mailText("mail.folders.manage"), symbol: "person.crop.circle", count: nil) {
                navigator.open(.settings(.internetAccounts))
            }
            .accessibilityIdentifier(MacMailIdentifiers.foldersAccounts)
            Text("mail.folders.footer", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.tertiary)
                .padding(.horizontal, MacMetrics.Spacing.small)
        }
        .padding(.top, 16)
    }
}

/// A folder with its unread count.
private struct MailFolderRow: View {

    // MARK: - Dependencies
    let name: String
    let symbol: String
    let count: Int?
    var isSelected = false
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(spacing: 7) {
                Image(systemName: symbol)
                    .font(.system(size: 12))
                    .foregroundStyle(isSelected ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.secondary))
                    .frame(width: 17)
                Text(verbatim: name).font(MacTypography.body).lineLimit(1)
                Spacer(minLength: 4)
                if let count, count > 0 {
                    Text(verbatim: String(count))
                        .font(MacTypography.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(height: MacMetrics.rowHeight)
            .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// The name of an account over its folders, with what its mailbox is doing; a click folds the folders.
private struct MailAccountHeader: View {

    // MARK: - Dependencies
    let account: MailFolderAccount
    let toggle: () -> Void
    @State private var isHovering = false

    private var showsChevron: Bool { isHovering || account.collapsed }

    // MARK: - Body
    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 5) {
                Text(verbatim: account.name).font(MacTypography.groupHeader).foregroundStyle(.secondary).lineLimit(1)
                if account.status != .ok { MailStatusLabel(status: account.status) }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(account.collapsed ? 0 : 90))
                    .opacity(showsChevron ? 1 : 0)
            }
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(height: 24)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .macHover($isHovering)
        .help([account.address, mailText(account.status.title)].compactMap(\.self).joined(separator: mailSeparator))
        .accessibilityValue(
            Text(account.collapsed ? "mail.folders.collapsed" : "mail.folders.expanded", bundle: .module)
        )
        .accessibilityIdentifier(MacMailIdentifiers.accountTogglePrefix + account.id)
    }
}

/// What a mailbox is doing, as a colored dot and a word.
private struct MailStatusLabel: View {

    let status: MailAccountStatus

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(verbatim: mailText(status.title)).font(MacTypography.caption).foregroundStyle(color).lineLimit(1)
        }
    }

    private var color: Color {
        switch status {
        case .ok: .green
        case .syncing: .orange
        case .error, .needsReauthorization: Theme.Colors.destructive
        }
    }
}

// MARK: - Status
private extension MailAccountStatus {

    var title: String.LocalizationValue {
        switch self {
        case .ok: "mail.status.ok"
        case .syncing: "mail.status.syncing"
        case .error: "mail.status.error"
        case .needsReauthorization: "mail.status.reauth"
        }
    }
}

// MARK: - Folders to drop on
extension MailThreadMove {

    /// What dropping a thread on a folder of this purpose does; the server files threads nowhere else.
    init?(folderPurpose: String) {
        switch folderPurpose {
        case "inbox": self = .restore
        case "archive": self = .archive
        case "trash": self = .trash
        default: return nil
        }
    }
}
