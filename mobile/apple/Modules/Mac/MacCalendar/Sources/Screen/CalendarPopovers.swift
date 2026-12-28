import CoreKit
import MacKit
import SwiftUI

/// What stands beside an item of the grid: its details, the form of a drawn event, or the list of a full day. The
/// popover hangs on an empty view over the item, which moves with it.
struct CalendarPopovers: View {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard
    let calendars: [CalendarRow]
    let models: any ScreenModelFactory
    /// Whether the details open here; beside the day view they have a place of their own.
    let showsDetails: Bool

    static let width: CGFloat = 330

    // MARK: - Body
    var body: some View {
        if let anchor = board.anchor {
            ZStack(alignment: .topLeading) {
                details
                form
                list
            }
            .frame(width: max(anchor.width, 1), height: max(anchor.height, 1))
            .padding(.leading, max(anchor.minX, 0))
            .padding(.top, max(anchor.minY, 0))
        }
    }

    /// What a popover hangs on. The content of a popover belongs to the element it hangs on, so without one VoiceOver
    /// would not find it.
    private var hook: some View {
        Color.clear.accessibilityElement().accessibilityIdentifier(MacCalendarIdentifiers.hook)
    }

    private var details: some View {
        hook.macPopover(
            isPresented: Binding(
                get: { showsDetails && board.isOpen && board.selectedItem != nil && board.mode != .year },
                set: { if !$0 { board.isOpen = false } }
            ),
            edge: .trailing,
            width: Self.width
        ) {
            if let item = board.selectedItem {
                Group {
                    if item.hasDetails {
                        CalendarEditorHolder(item: item, board: board, calendars: calendars, models: models)
                            .id([item.key, item.spaceId ?? ""])
                    } else {
                        CalendarFactView(item: item)
                    }
                }
                .background { CalendarPopoverKeys { board.isOpen = false } }
            }
        }
    }

    private var form: some View {
        hook.macPopover(
            isPresented: Binding(get: { board.isDraftOpen }, set: { if !$0 { board.leaveNewItem() } }),
            edge: .trailing,
            width: Self.width
        ) {
            CalendarNewItemHolder(board: board, models: models)
        }
    }

    @ViewBuilder private var list: some View {
        if let day = board.listedDay, board.mode == .month {
            hook.macPopover(
                isPresented: Binding(get: { board.listedDay != nil }, set: { if !$0 { board.endList() } }),
                edge: .trailing,
                width: 280
            ) {
                CalendarDayList(day: day, board: board)
            }
        }
    }
}

/// The form of the drawn event with its shared model.
struct CalendarNewItemHolder: View {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        Group {
            if let form = board.newItem {
                CalendarNewItemView(
                    form: form,
                    draft: Binding(
                        get: { board.draft ?? CalendarDraft(day: board.day, endDay: board.day) },
                        set: { if board.draft != nil { board.draft = $0 } }
                    ),
                    submit: { board.submitNewItem() },
                    cancel: { board.dropNewItem() }
                )
            } else {
                Color.clear.frame(height: 330)
            }
        }
        .onAppear {
            guard board.newItem == nil, let draft = board.draft else { return }
            board.newItem = CalendarNewItem(model: models.makeNewItem(day: draft.day.key))
        }
    }
}

// MARK: - New item
extension CalendarBoard {

    /// Creates what the form holds; the form closes once it exists.
    func submitNewItem() {
        guard let newItem, let draft else { return }
        newItem.submit(draft)
    }

    /// Cancel or Escape: the form is dropped. One that is being created already goes on, so that a refusal is heard of.
    func dropNewItem() {
        if newItem?.isSaving == true { handOver() }
        isDraftOpen = false
        draft = nil
        newItem = nil
        reopenRefused()
    }

    /// The form was closed by a click beside it: what has a title is created, an empty form is dropped.
    func leaveNewItem() {
        guard isDraftOpen || newItem != nil else { return }
        let isKept = newItem.map { $0.hasTitle || $0.isSaving } ?? false
        handOver()
        // The block of an item that is being created stays until the item is there.
        if !isKept { dropNewItem() }
    }

    /// The form gives way to something else. With a title, or on its way already, it goes on without the popover, so
    /// that another item can be drawn meanwhile.
    func handOver() {
        isDraftOpen = false
        guard let form = newItem else { return }
        newItem = nil
        guard let draft, form.hasTitle || form.isSaving else { return }
        sentItems.append(form)
        form.submit(draft)
    }

    /// Follows what a form made, unless the person went on to something else.
    func created(_ id: String, by form: CalendarNewItem) {
        form.made()
        sentItems.removeAll { $0 === form }
        guard isLatest(form), let day = form.draft?.day else {
            reopenRefused()
            return
        }
        isDraftOpen = false
        draft = nil
        newItem = nil
        let made = Selection(key: id, id: id, day: day)
        awaited = made
        selection = made
        reopenRefused()
    }

    private func isLatest(_ form: CalendarNewItem) -> Bool {
        newItem === form || (newItem == nil && !isDraftOpen && selection == nil && isFree(for: form))
    }

    /// Whether nothing is drawn but the block of `form`.
    private func isFree(for form: CalendarNewItem) -> Bool { draft == nil || draft == form.draft }

    /// A form that was left and refused opens again with the reason, after the one that is open now.
    func reopenRefused() {
        guard !isDraftOpen, let form = sentItems.first(where: \.isRefused), isFree(for: form),
              let draft = form.draft else { return }
        sentItems.removeAll { $0 === form }
        self.draft = draft
        openDraft()
        newItem = form
        reveal(draft.day)
    }

    /// The session ended: nothing that was filled in is created any more.
    func forgetItems() {
        isDraftOpen = false
        draft = nil
        newItem = nil
        sentItems = []
    }

    var hasRefusedItem: Bool { (sentItems + [newItem].compactMap { $0 }).contains(where: \.isRefused) }

    /// Whether something waits for the device or the server.
    var isWriting: Bool {
        store.currentState.busy || (sentItems + [newItem].compactMap { $0 }).contains(where: \.isSaving)
    }

    /// Whether something would be lost if the page went away now.
    var hasWork: Bool { isWriting || newItem?.hasTitle == true || !sentItems.isEmpty }
}

/// Follows the shared model of a form for as long as the page keeps it.
struct CalendarNewItemHost: View {

    // MARK: - Dependencies
    let form: CalendarNewItem
    @ObservedObject private var store: CalendarNewItem.Store
    let board: CalendarBoard

    // MARK: - Init
    init(form: CalendarNewItem, board: CalendarBoard) {
        self.form = form
        store = form.store
        self.board = board
    }

    // MARK: - Body
    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .observing(store) { [weak board, form] effect in
                switch effect {
                case .created(let id, _): board?.created(id, by: form)
                }
            }
            .onChange(of: store.state.phase) { board.reopenRefused() }
    }
}
