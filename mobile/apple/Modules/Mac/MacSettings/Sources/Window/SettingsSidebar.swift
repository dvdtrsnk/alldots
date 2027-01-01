import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The pages of the Settings window: the person on top, the others in groups, each with the tile the iPhone app gives
/// its row and a badge for what needs the person. ↑ and ↓ move between them, so the rows take no focus of their own.
struct SettingsSidebar: View {

    // MARK: - Dependencies
    @Binding var selection: MacSettingsPage
    let profile: ProfileState
    let appBlocking: Bool
    /// Off while a list of the page has the arrows.
    let takesArrows: Bool
    /// How many invitations to projects wait.
    let invitations: Int

    static let width: CGFloat = 216

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                person
                ForEach(SettingsPlace.groups(appBlocking: appBlocking), id: \.first?.id) { group in
                    VStack(spacing: 1) {
                        ForEach(group) { row($0) }
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 12)
        }
        .scrollBounceBehavior(.basedOnSize)
        .padding(.top, 44)
        .frame(width: Self.width)
        .macGlass(.sidebar, in: .rect)
        .onMacKeyDown(isEnabled: takesArrows) { press in
            // A stepper or a radio button that has the keyboard takes the arrows itself.
            guard press.isPlain, !(NSApp.keyWindow?.firstResponder is NSControl) else { return false }
            switch press.key {
            case .upArrow: move(-1)
            case .downArrow: move(1)
            case .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete, .home, .end, .pageUp, .pageDown,
                 .character: return false
            }
            return true
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.sidebar)
    }
}

// MARK: - Subviews
private extension SettingsSidebar {

    var person: some View {
        Button { selection = .profile } label: {
            HStack(spacing: 9) {
                ProfileAvatar(name: profile.name, email: profile.email, size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: profile.name ?? profile.email ?? "").font(MacTypography.bodyStrong)
                    Text("settings.account", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .frame(height: 44)
            .macRow(isSelected: selection == .profile)
        }
        .buttonStyle(.plain)
        .focusable(false)
        .help(profile.email ?? "")
        .accessibilityAddTraits(selection == .profile ? .isSelected : [])
        .accessibilityIdentifier(MacSettingsIdentifiers.sidebarPrefix + MacSettingsPage.profile.identifier)
    }

    func row(_ place: SettingsPlace) -> some View {
        let isSelected = selection.row == place.page
        return Button { selection = place.page } label: {
            HStack(spacing: 8) {
                AppIconTile(symbol: place.symbol, tint: place.tint, size: 20)
                Text(verbatim: place.title)
                    .font(MacTypography.body.weight(isSelected ? .semibold : .regular))
                    .lineLimit(1)
                Spacer(minLength: 0)
                badge(place.page)
            }
            .padding(.horizontal, 8)
            .frame(height: MacMetrics.rowHeight)
            .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .focusable(false)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacSettingsIdentifiers.sidebarPrefix + place.page.identifier)
    }

    @ViewBuilder
    func badge(_ page: MacSettingsPage) -> some View {
        let count = switch page {
        case .internetAccounts: profile.figures?.mailAccountsNeedingReauth ?? 0
        case .semp: profile.figures?.problemCount ?? 0
        case .projectInvitations: invitations
        case .profile, .internetAccount, .calendars, .notifications, .appearance, .shortcuts, .modules, .devices,
             .aiUsage, .appBlocking, .trash, .about: 0
        }
        if count > 0 {
            Text(count, format: .number)
                .font(MacTypography.groupHeader.monospacedDigit())
                .foregroundStyle(.white)
                .padding(.horizontal, 5)
                .frame(minWidth: 17, minHeight: 17)
                .background(.red, in: .capsule)
        }
    }

    func move(_ step: Int) {
        let pages = [.profile] + SettingsPlace.groups(appBlocking: appBlocking).joined().map(\.page)
        guard let index = pages.firstIndex(of: selection.row) else { return }
        selection = pages[min(max(index + step, 0), pages.count - 1)]
    }
}

/// The initials of the person on a disc, as the sidebar of the app shows them.
struct ProfileAvatar: View {

    let name: String?
    let email: String?
    let size: CGFloat

    var body: some View {
        Text(verbatim: AccountFormat.initials(name: name, email: email))
            .font(.system(size: size * 0.4, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color.indigo, in: .circle)
            .accessibilityHidden(true)
    }
}
