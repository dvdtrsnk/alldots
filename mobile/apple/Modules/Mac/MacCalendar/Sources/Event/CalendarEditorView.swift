import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The details of the selected event or task, edited in place: beside its block in a popover, and in the day view at
/// the side.
struct CalendarEditorView: View {

    // MARK: - Dependencies
    @ObservedObject private var editor: CalendarEditor
    @ObservedObject private var store: CalendarEditor.Store
    let item: CalendarItem
    let board: CalendarBoard
    /// The calendars an event can be put on.
    let calendars: [CalendarRow]
    /// The day view has room for it and lets it grow; a popover scrolls past a height.
    var isAtSide = false
    @FocusState private var focus: CalendarEditor.Field?

    // MARK: - Init
    init(
        editor: CalendarEditor, item: CalendarItem, board: CalendarBoard, calendars: [CalendarRow],
        isAtSide: Bool = false
    ) {
        self.editor = editor
        store = editor.store
        self.item = item
        self.board = board
        self.calendars = calendars
        self.isAtSide = isAtSide
    }

    // MARK: - Body
    var body: some View {
        Group {
            switch store.state.phase {
            case .loading:
                MacStatusView(.loading).frame(height: 150)
            case .failure(let failure):
                MacStatusView(.failure(failure) { store.send(.retry) }).frame(height: 170)
            case .content:
                content
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.editor)
    }
}

// MARK: - Content
private extension CalendarEditorView {

    var state: ItemDetailsState { store.state }
    var isEvent: Bool { editor.kind == .event }
    var canEdit: Bool { item.isEditable(in: state) }
    /// What the event's calendar does not hold stays with the person while the calendar decides about the event.
    var canEditOwn: Bool { canEdit || (state.calendarLock != nil && !state.readOnly) }
    /// The calendar holds the event's title, place, times and link; they are text then.
    var isLocked: Bool { state.calendarLock != nil }

    var content: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    heading.disabled(!canEdit && !isLocked)
                    Divider()
                    if isEvent {
                        CalendarEventSchedule(state: state, send: editor.send).disabled(!canEdit && !isLocked)
                        if let lock = state.calendarLock {
                            Text(verbatim: lock.macText)
                                .font(MacTypography.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier(MacCalendarIdentifiers.editorLock)
                        }
                        // The alert and the travel time of an item of a shared project are each person's own.
                        CalendarEventOptions(
                            state: state, canEdit: canEdit, hasOwnValues: item.spaceId != nil, send: editor.send
                        )
                    } else {
                        CalendarTaskSchedule(state: state, send: editor.send).disabled(!canEdit)
                    }
                    CalendarProjectRow(state: state, send: editor.send) { open($0) }.disabled(!canEditOwn)
                    if !state.people.isEmpty || state.company != nil { relations.disabled(!canEditOwn) }
                    if let attendance = state.attendance {
                        Divider()
                        CalendarAttendanceView(attendance: attendance, editor: editor)
                    }
                    Divider()
                    notes.disabled(!canEdit && !isLocked)
                    if isEvent { link }
                }
                .padding(14)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: isAtSide ? .infinity : 520)
            .fixedSize(horizontal: false, vertical: !isAtSide)
            if let attendance = state.attendance, attendance.canRespond {
                Divider()
                CalendarAnswerBar(attendance: attendance, send: editor.send)
            }
            Divider()
            footer
        }
        .onChange(of: focus) { old, _ in old.map(editor.commit) }
    }

    // MARK: - Heading
    var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                if !isEvent { mark }
                title
                // The calendar of an event of a shared project is the project's.
                if isEvent, item.spaceId == nil { calendarMenu }
            }
            if isEvent { place }
            if let note = item.note {
                Text(verbatim: note)
                    .font(MacTypography.caption)
                    .foregroundStyle(item.noteWarns ? Color(nsColor: CalendarPalette.warning) : .secondary)
            }
        }
    }

    @ViewBuilder var title: some View {
        if isLocked {
            Text(verbatim: item.shownTitle)
                .font(MacTypography.sectionTitle)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(MacCalendarIdentifiers.editorTitle)
        } else {
            TextField(text: editor.binding(.title), axis: .vertical) {
                Text("newItem.name.prompt", bundle: .module)
            }
            .textFieldStyle(.plain)
            .font(MacTypography.sectionTitle)
            .strikethrough(state.done || state.skipped)
            .lineLimit(1...4)
            .focused($focus, equals: .title)
            .onSubmit { editor.commit(.title) }
            .accessibilityIdentifier(MacCalendarIdentifiers.editorTitle)
        }
    }

    @ViewBuilder var place: some View {
        if isLocked {
            if !editor.text(.place).isEmpty {
                Text(verbatim: editor.text(.place))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorPlace)
            }
        } else {
            TextField(text: editor.binding(.place)) { Text("newItem.place.prompt", bundle: .module) }
                .textFieldStyle(.plain)
                .foregroundStyle(.secondary)
                .focused($focus, equals: .place)
                .onSubmit { editor.commit(.place) }
                .accessibilityIdentifier(MacCalendarIdentifiers.editorPlace)
        }
    }

    var mark: some View {
        TaskMarkButton(onToggle: { editor.send(.toggleDone) }, onSkip: { editor.send(.skip) }, mark: {
            Image(systemName: markSymbol)
                .font(.system(size: 16))
                .foregroundStyle(Color(calendar: item.color))
        })
        .macHelp(Text(item.isClosed ? "calendar.menu.markOpen" : "calendar.menu.markDone", bundle: .module))
        .accessibilityIdentifier(MacCalendarIdentifiers.editorDone)
    }

    var markSymbol: String {
        if state.skipped { return "xmark.circle" }
        if state.done { return "smallcircle.filled.circle" }
        return state.missed ? "circle.dashed" : "circle"
    }

    /// The calendar of the event as a dot in its colour, at the corner as in the system Calendar.
    var calendarMenu: some View {
        Menu {
            ForEach(calendars) { calendar in
                Button { editor.send(.selectCalendar(calendar.id)) } label: {
                    Label { Text(verbatim: calendar.name) } icon: { CalendarDot(color: calendar.color).image }
                }
                .disabled(calendar.id == state.calendar?.id)
            }
        } label: {
            CalendarDot(color: state.calendar?.color ?? item.color).menuLabel
        }
        .menuStyle(.button)
        .macButton(.quiet)
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(!canEdit)
        .macHelp(Text(verbatim: CalendarItem.words("calendar.editor.calendar", state.calendar?.title ?? "")))
        .accessibilityIdentifier(MacCalendarIdentifiers.editorCalendar)
    }

    // MARK: - Relations
    @ViewBuilder var relations: some View {
        if !state.people.isEmpty {
            CalendarFormRow(label: "details.people") {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(state.people) { person in
                        Button(person.title) {
                            open(.collectionItem(id: person.id, databaseKey: "people", spaceId: item.spaceId))
                        }
                            .buttonStyle(.link)
                    }
                }
            }
        }
        if let company = state.company {
            CalendarFormRow(label: "details.company") {
                Button(company.title) {
                    open(.collectionItem(id: company.id, databaseKey: "companies", spaceId: item.spaceId))
                }
                    .buttonStyle(.link)
            }
        }
    }

    // MARK: - Notes
    @ViewBuilder var notes: some View {
        if isLocked {
            Text(verbatim: editor.text(.notes))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(MacCalendarIdentifiers.editorNotes)
        } else {
            TextField(text: editor.binding(.notes), axis: .vertical) { Text("newItem.notes", bundle: .module) }
                .textFieldStyle(.plain)
                .lineLimit(1...10)
                .focused($focus, equals: .notes)
                .accessibilityIdentifier(MacCalendarIdentifiers.editorNotes)
        }
    }

    var link: some View {
        HStack(spacing: 6) {
            if isLocked {
                Text(verbatim: editor.text(.url))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorUrl)
            } else {
                TextField(text: editor.binding(.url)) { Text("newItem.url", bundle: .module) }
                    .textFieldStyle(.plain)
                    .focused($focus, equals: .url)
                    .onSubmit { editor.commit(.url) }
                    .disabled(!canEdit)
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorUrl)
            }
            if let url = URL(string: editor.text(.url)), url.isOpenable {
                Link(destination: url) { Image(systemName: "arrow.up.right.square") }
                    .macHelp(Text("calendar.editor.openLink", bundle: .module))
            }
        }
    }

    // MARK: - Footer
    var footer: some View {
        HStack(spacing: 2) {
            Button { open(.item(kind: editor.kind, id: item.id, spaceId: item.spaceId)) } label: {
                Text("calendar.menu.showDetails", bundle: .module)
            }
            .accessibilityIdentifier(MacCalendarIdentifiers.editorDetails)
            if isEvent {
                Button { open(.meeting(eventId: item.id, spaceId: item.spaceId), .current) } label: {
                    Text("calendar.menu.openMeeting", bundle: .module)
                }
                .accessibilityIdentifier(MacCalendarIdentifiers.editorMeeting)
            }
            Spacer(minLength: 0)
            if canEdit {
                Button { board.delete(item) } label: { Image(systemName: "trash") }
                    .macButton(.icon)
                    .macHelp(Text("calendar.menu.delete", bundle: .module))
                    .accessibilityIdentifier(MacCalendarIdentifiers.editorDelete)
            }
        }
        .macButton(.quiet)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
    }

    func open(_ destination: MacDestination, _ plain: MacDisposition? = nil) {
        board.isOpen = false
        board.open(destination, MacDisposition.requested ?? plain)
    }
}

/// A round mark in the colour of a calendar.
struct CalendarDot: View {

    let color: String
    var size: CGFloat = 11

    var body: some View {
        Circle().fill(Color(calendar: color)).frame(width: size, height: size)
    }

    /// The mark as an image, which is all a menu shows of an icon.
    @MainActor var image: Image {
        let side = size
        let tint = CalendarPalette.tint(color)
        return Image(nsImage: NSImage(size: CGSize(width: side, height: side), flipped: false) { frame in
            tint.setFill()
            NSBezierPath(ovalIn: frame.insetBy(dx: 0.5, dy: 0.5)).fill()
            return true
        })
    }

    /// The label of the menu that changes the calendar. The system's menu button shows one image and one text, so the
    /// arrows are the text.
    @MainActor var menuLabel: some View {
        Label {
            Text(Image(systemName: "chevron.up.chevron.down")).font(.system(size: 8, weight: .semibold))
        } icon: {
            image
        }
    }
}
