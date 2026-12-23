import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// An item captured today that has no card: where it stands, what it holds, and what its processing made. It can be
/// changed or deleted once it is on the server; one that waits on the device only shows.
struct InboxItemPane: View {

    // MARK: - Dependencies
    let item: JournalInboxItem
    @ObservedObject var desk: InboxDesk
    let perform: (InboxAct) -> Void

    // MARK: - State
    @State private var isPickingTime = false
    @State private var picking: CaptureFilePicking?
    @State private var problem: CaptureFileProblem?
    @State private var isHovering = false
    @State private var margin = InboxCardPane.margin(in: .infinity)
    @Environment(\.macTextScale)
    private var scale

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MacMetrics.Spacing.medium) {
                header
                source
                if item.status == .waiting {
                    Text("inbox.item.waiting.hint", bundle: .module)
                        .font(MacTypography.body)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 2)
                }
                if item.target != nil {
                    Button { perform(.openTarget) } label: {
                        Label { Text("inbox.item.openTarget", bundle: .module) } icon: {
                            Image(systemName: "arrow.up.forward")
                        }
                    }
                    .buttonStyle(.inboxOutline)
                    .accessibilityIdentifier(MacInboxIdentifiers.itemTarget)
                }
                if isEditable { properties.padding(.top, 4) }
            }
            .frame(maxWidth: InboxCardPane.width, alignment: .leading)
            .padding(.horizontal, margin)
            .padding(.top, 6)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .onGeometryChange(for: CGFloat.self) { InboxCardPane.margin(in: $0.size.width) } action: { margin = $0 }
        .captureFilePickers($picking) { take($0) }
        .task { desk.capture.send(.loadTypes) }
        .alert(
            Text("inbox.item.changeFailed", bundle: .module),
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }),
            presenting: problem
        ) { _ in
            Button(role: .cancel) {} label: { Text("inbox.dismiss", bundle: .module) }
        } message: {
            Text(verbatim: $0.message)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.item)
    }
}

// MARK: - Subviews
private extension InboxItemPane {

    var header: some View {
        HStack(spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: item.status.symbol).font(.system(size: 11, weight: .semibold))
                Text(verbatim: item.status.title ?? inboxText("inbox.item.status.captured"))
                    .font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(item.status.tint)
            .padding(.horizontal, 9)
            .frame(height: 24)
            .background(item.status.tint.opacity(0.14), in: .capsule)
            .fixedSize()
            Spacer(minLength: 0)
            if isChanging { InboxDelayedSpinner() }
            Menu {
                InboxItemMenu(item: item, canEdit: isEditable, perform: perform)
            } label: {
                Image(systemName: "ellipsis")
            }
            .menuStyle(.button)
            .buttonStyle(.macIcon)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text("inbox.more", bundle: .module))
        }
    }

    var source: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let text = item.text, !text.isEmpty {
                Text(verbatim: text)
                    .font(MacTypography.reading(scale: scale))
                    .lineSpacing(2)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.trailing, isEditable ? 20 : 0)
            }
            if !item.attachments.isEmpty {
                InboxAttachmentTiles(
                    attachments: item.attachments,
                    owner: .item(item.id),
                    files: desk.attachments,
                    remove: isEditable ? { attachment in
                        change(.removeItemAttachment(itemId: item.id, attachmentId: attachment.id))
                    } : nil
                )
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Color.primary.opacity(0.04), in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .overlay(alignment: .topTrailing) {
            if isEditable {
                Button { perform(.editText) } label: { Image(systemName: "pencil") }
                    .buttonStyle(.macIcon)
                    .macHelp(Text("inbox.item.edit", bundle: .module))
                    .opacity(isHovering ? 1 : 0)
                    .padding(6)
                    .accessibilityIdentifier(MacInboxIdentifiers.itemEdit)
            }
        }
        .macHover($isHovering)
    }

    // MARK: Properties
    var properties: some View {
        VStack(alignment: .leading, spacing: 1) {
            InboxFieldRow(field: property(inboxText("inbox.item.time"))) {
                Button { isPickingTime = true } label: {
                    Text(verbatim: timeText)
                        .font(.system(size: 13.5))
                        .monospacedDigit()
                        .inboxValue(isActive: isPickingTime)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("inbox.item.time", bundle: .module))
                .accessibilityValue(Text(verbatim: timeText))
                .accessibilityIdentifier(MacInboxIdentifiers.itemTime)
                .macPopover(isPresented: $isPickingTime, width: 190) {
                    InboxTimeForm(time: item.time ?? ClockTime.string(from: .now)) { time in
                        isPickingTime = false
                        if time != item.time { change(.changeTime(itemId: item.id, time: time)) }
                    }
                }
            }
            InboxFieldRow(field: property(inboxText("inbox.capture.type"))) { typeMenu }
            InboxFieldRow(field: property(inboxText("inbox.item.attachments"))) {
                Menu { CapturePickerButtons(picking: $picking) } label: {
                    Text("inbox.capture.attach", bundle: .module)
                }
                .menuStyle(.button)
                .buttonStyle(.macQuiet)
                .menuIndicator(.hidden)
                .fixedSize()
                .padding(.leading, -6)
                .accessibilityIdentifier(MacInboxIdentifiers.itemAttach)
            }
        }
    }

    var typeMenu: some View {
        Menu {
            Picker(selection: Binding(get: { item.typeId }, set: changeType)) {
                ForEach(desk.capture.state.types) { type in
                    Text(verbatim: "\(type.emoji) \(type.label)").tag(String?.some(type.id))
                }
            } label: {
                Text("inbox.capture.type", bundle: .module)
            }
            .pickerStyle(.inline)
        } label: {
            Text(verbatim: typeText)
        }
        .menuStyle(.button)
        .buttonStyle(.macQuiet)
        .fixedSize()
        .padding(.leading, -6)
        .accessibilityLabel(Text("inbox.capture.type", bundle: .module))
        .accessibilityValue(Text(verbatim: typeText))
        .accessibilityIdentifier(MacInboxIdentifiers.itemType)
    }

    var timeText: String { InboxFormatting.time(item.time) ?? inboxText("inbox.pickTime") }

    var typeText: String {
        let type = desk.capture.state.types.first { $0.id == item.typeId }
        return type.map { "\($0.emoji) \($0.label)" } ?? item.emoji ?? inboxText("inbox.pick")
    }

    /// The name of a property as a field of a card has it.
    func property(_ title: String) -> InboxField {
        InboxField(key: title, type: .info, label: title)
    }
}

// MARK: - Actions
private extension InboxItemPane {

    var isChanging: Bool { desk.writing.isChanging(item.id) }

    var isEditable: Bool { desk.isChangeable(item) }

    func change(_ action: InboxCaptureAction) { desk.writing.change(item.id, with: action) }

    func changeType(_ typeId: String?) {
        guard let typeId, typeId != item.typeId else { return }
        change(.changeType(itemId: item.id, typeId: typeId))
    }

    func take(_ result: Result<CaptureFile, CaptureFileProblem>) {
        switch result {
        case .success(let file): desk.writing.attach(file, to: item.id)
        case .failure(let problem): self.problem = problem
        }
    }
}
