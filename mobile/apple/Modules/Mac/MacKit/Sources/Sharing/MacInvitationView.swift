import CoreKit
import SwiftUI

/// One waiting invitation to a project, as the sidebar and the settings show it: who invites, to what, in which role,
/// and the two answers.
public struct MacInvitationView: View {

    // MARK: - Dependencies
    private let invitation: ProjectInvitationRow
    private let isAnswering: Bool
    private let isDisabled: Bool
    private let accept: () -> Void
    private let decline: () -> Void

    // MARK: - Init
    public init(
        _ invitation: ProjectInvitationRow,
        isAnswering: Bool,
        isDisabled: Bool,
        accept: @escaping () -> Void,
        decline: @escaping () -> Void
    ) {
        self.invitation = invitation
        self.isAnswering = isAnswering
        self.isDisabled = isDisabled
        self.accept = accept
        self.decline = decline
    }

    // MARK: - Body
    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(String(
                    format: String(localized: "invitation.from", bundle: .module),
                    locale: .current, invitation.inviterName
                ))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                Text(verbatim: invitation.projectName)
                    .font(MacTypography.bodyStrong)
                    .lineLimit(2)
                Text(invitation.role == .viewer ? "invitation.canRead" : "invitation.canEdit", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacKitIdentifiers.invitationPrefix + invitation.id)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { buttons }
                VStack(alignment: .leading, spacing: 6) { buttons }
            }
            .disabled(isDisabled)
        }
    }
}

// MARK: - Subviews
private extension MacInvitationView {

    @ViewBuilder var buttons: some View {
        Button(action: decline) { Text("invitation.decline", bundle: .module) }
            .macButton(.second())
            .accessibilityLabel(label("invitation.decline.label"))
            .accessibilityIdentifier(MacKitIdentifiers.invitationDeclinePrefix + invitation.id)
        Button(action: accept) { Text("invitation.accept", bundle: .module) }
            .macButton(.primary)
            .accessibilityLabel(label("invitation.accept.label"))
            .accessibilityIdentifier(MacKitIdentifiers.invitationAcceptPrefix + invitation.id)
        if isAnswering { ProgressView().controlSize(.small) }
    }

    func label(_ key: String.LocalizationValue) -> Text {
        Text(verbatim: String(
            format: String(localized: key, bundle: .module), locale: .current, invitation.projectName
        ))
    }
}

// MARK: - Preview
#Preview {
    MacInvitationView(
        ProjectInvitationRow(
            id: "i", projectId: "p", projectName: "Jarní oprava chalupy", inviterName: "David", role: .editor
        ),
        isAnswering: false, isDisabled: false, accept: {}, decline: {}
    )
    .frame(width: 184)
    .padding()
}
