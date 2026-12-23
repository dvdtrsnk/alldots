import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The column of the list: the field that captures, how much there is to decide, and the cards in the order of the
/// stack, the requests of Semp first. Over them is what was captured today and is on its way to a card, under them
/// what was decided of it.
struct InboxList: View {

    // MARK: - Dependencies
    @ObservedObject var desk: InboxDesk
    @ObservedObject var draft: InboxCaptureDraft
    @Binding var isDecidedOpen: Bool
    let perform: (InboxAct, InboxRowID) -> Void
    let onWriting: (Bool) -> Void

    // MARK: - State
    @State private var isDropTarget = false
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            InboxCaptureField(
                capture: desk.capture,
                draft: draft,
                style: .box,
                isDropTarget: isDropTarget,
                onWriting: onWriting
            )
            .padding(.horizontal, 10)
            .padding(.bottom, 8)
            counter
            rows
        }
        .onDrop(of: CaptureFile.droppedTypes, isTargeted: $isDropTarget) { providers in
            attach(providers)
            return true
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.list)
    }
}

// MARK: - Subviews
private extension InboxList {

    var counter: some View {
        HStack(spacing: 4) {
            Group {
                if draft.notice == .captured {
                    Label { Text("inbox.capture.done", bundle: .module) } icon: { Image(systemName: "checkmark") }
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityIdentifier(MacInboxIdentifiers.captureNotice)
                } else {
                    Text(verbatim: counterText).foregroundStyle(.secondary)
                }
            }
            .font(MacTypography.groupHeader)
            .lineLimit(1)
            Spacer(minLength: 4)
            if desk.kinds.count > 1 || desk.filter != nil { filterMenu }
        }
        .padding(.leading, 18)
        .padding(.trailing, 12)
        .frame(height: 28)
        .task(id: draft.notice) {
            guard draft.notice == .captured, (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            draft.notice = nil
        }
    }

    var counterText: String {
        guard let content = desk.content else { return " " }
        return content.cards.isEmpty ? inboxText("inbox.counter.done") : inboxText("inbox.counter", content.cards.count)
    }

    var filterMenu: some View {
        Menu {
            Picker(selection: Binding(get: { desk.filter }, set: { desk.show(kind: $0) })) {
                Text("inbox.filter.all", bundle: .module).tag(InboxCardType?.none)
                Divider()
                ForEach(desk.kinds, id: \.type) { kind in
                    Label {
                        Text(verbatim: "\(kind.type.title) (\(kind.count))")
                    } icon: {
                        Image(systemName: kind.type.symbol)
                    }
                    .tag(InboxCardType?.some(kind.type))
                }
            } label: {
                Text("inbox.filter", bundle: .module)
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            Text(verbatim: desk.filter?.title ?? inboxText("inbox.filter.all"))
                .foregroundStyle(desk.filter == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Theme.Colors.appAccent))
        }
        .menuStyle(.button)
        .buttonStyle(.macQuiet)
        .fixedSize()
        .help(Text("inbox.filter", bundle: .module))
        .accessibilityIdentifier(MacInboxIdentifiers.filter)
    }

    var rows: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(desk.sections) { section in
                        header(section)
                        if section.kind != .decided || isDecidedOpen {
                            ForEach(section.rows) { row in rowView(row) }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 24)
                .animation(reduceMotion ? nil : MacMetrics.animation, value: desk.sections.flatMap(\.rows).map(\.id))
                .id(Self.top)
            }
            // A new capture goes to the top, over the rows the list was scrolled to.
            .onChange(of: newCapture) { _, new in
                if new != nil { proxy.scrollTo(Self.top, anchor: .top) }
            }
            .onChange(of: selectedPlace) { _, place in
                guard let id = place?.id else { return }
                // The rows beside it too, so that the list shows where the next key leads.
                let ids = desk.sections.flatMap(\.rows).map(\.id)
                if let index = ids.firstIndex(of: id) {
                    ids[max(index - 1, 0)...min(index + 1, ids.count - 1)].forEach { proxy.scrollTo($0) }
                }
                proxy.scrollTo(id)
            }
        }
    }

    static var top: String { "top" }

    /// The newest captured item while the list says that a capture is kept, whichever of the two comes first.
    var newCapture: InboxRowID? {
        guard draft.notice == .captured else { return nil }
        return desk.captured.last.map { .item($0.id) }
    }

    /// The selected row and its section: a captured item that is changed leaves for another one, and stays in view.
    var selectedPlace: SelectedPlace? {
        desk.selection.flatMap { id in
            let section = desk.sections.first { $0.rows.contains { $0.id == id } }
            return section.map { SelectedPlace(id: id, section: $0.kind) }
        }
    }

    struct SelectedPlace: Equatable {

        let id: InboxRowID
        let section: InboxSection.Kind
    }

    @ViewBuilder
    func header(_ section: InboxSection) -> some View {
        let count = Text(verbatim: "\(section.rows.count)").foregroundStyle(.tertiary)
        if section.kind == .decided {
            Button { isDecidedOpen.toggle() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .bold))
                        .rotationEffect(.degrees(isDecidedOpen ? 90 : 0))
                        .accessibilityHidden(true)
                    Text(verbatim: section.title)
                    count
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .modifier(InboxSectionHeaderStyle())
            .accessibilityValue(Text(isDecidedOpen ? "inbox.open" : "inbox.folded", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.decidedToggle)
        } else if desk.sections.filter({ $0.kind != .decided }).count > 1 {
            HStack(spacing: 5) {
                Text(verbatim: section.title)
                count
            }
            .modifier(InboxSectionHeaderStyle())
            .accessibilityAddTraits(.isHeader)
        }
    }

    func rowView(_ row: InboxRow) -> some View {
        Button {
            desk.select(row.id)
            desk.isDetailOpen = true
        } label: {
            InboxRowView(row: row, isSelected: desk.selection == row.id)
        }
        .buttonStyle(.plain)
        .help(row.title)
        .sempDraggable(row.sempTarget)
        .contextMenu { menu(row.id) }
        .accessibilityAddTraits(desk.selection == row.id ? .isSelected : [])
        .accessibilityIdentifier(row.id.identifier)
        .id(row.id)
        .transition(.opacity)
    }

    @ViewBuilder
    func menu(_ id: InboxRowID) -> some View {
        if let card = desk.content?.cards.first(where: { InboxRowID.card($0.id) == id }) {
            InboxCardMenu(
                card: card,
                canEdit: desk.isSourceChangeable(card),
                isBusy: desk.content?.busy == true
            ) { perform($0, id) }
        } else if let item = desk.captured.first(where: { InboxRowID.item($0.id) == id }) {
            InboxItemMenu(item: item, canEdit: desk.isChangeable(item)) { perform($0, id) }
        }
    }

    func attach(_ providers: [NSItemProvider]) {
        guard let provider = providers.first else { return }
        Task {
            switch await Result.reading({ () throws(CaptureFileProblem) in try await CaptureFile.read(provider) }) {
            case .success(let file):
                draft.notice = providers.count > 1 ? .oneFile : nil
                draft.attach(file, to: desk.capture)
            case .failure(let problem): draft.notice = .problem(problem)
            }
            draft.focusRequests += 1
        }
    }
}

private struct InboxSectionHeaderStyle: ViewModifier {

    func body(content: Content) -> some View {
        content
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .padding(.leading, 8)
            .padding(.top, 10)
            .padding(.bottom, 3)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
