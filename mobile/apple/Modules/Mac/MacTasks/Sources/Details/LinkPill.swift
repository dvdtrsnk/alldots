import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The chain beside a value that comes from another item: a click tells what the link means and ends or renews it.
struct LinkPill: View {

    // MARK: - Dependencies
    let subject: LinkSubject
    let link: ValueLink
    var send: (ItemDetailsAction) -> Void = { _ in }

    // MARK: - State
    @State private var isOpen = false

    // MARK: - Body
    var body: some View {
        Button { isOpen = true } label: {
            Image(systemName: symbol)
                .font(.system(size: 11))
                .foregroundStyle(link.state == .inherited ? Theme.Colors.appAccent : .secondary)
                .macChip(tint: link.state == .inherited ? Theme.Colors.appAccent : nil)
                .macRow(radius: 11)
        }
        .buttonStyle(.plain)
        .macHelp(Text(verbatim: LinkTexts.title(subject, link)))
        .accessibilityIdentifier(MacTasksIdentifiers.linkPrefix + "\(subject)")
        .macPopover(isPresented: $isOpen, width: 300) { explanation }
    }
}

// MARK: - Subviews
private extension LinkPill {

    var explanation: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: LinkTexts.title(subject, link)).font(MacTypography.bodyStrong)
            Text(verbatim: LinkTexts.text(subject, link))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let value = subject.linkedValue {
                if link.state == .inherited { button("link.action.unlink", .unlink(value)) }
                if link.state == .broken { button("link.action.relink", .relink(value)) }
            }
        }
        .padding(14)
    }

    func button(_ title: LocalizedStringKey, _ action: ItemDetailsAction) -> some View {
        Button {
            isOpen = false
            send(action)
        } label: {
            Text(title, bundle: .module)
        }
        .buttonStyle(.macOutline())
        .padding(.top, 2)
        .accessibilityIdentifier(MacTasksIdentifiers.linkAction)
    }

    var symbol: String {
        switch link.state {
        case .inherited: "link"
        case .broken: "personalhotspot.slash"
        case .derived: "arrow.turn.down.right"
        }
    }
}
