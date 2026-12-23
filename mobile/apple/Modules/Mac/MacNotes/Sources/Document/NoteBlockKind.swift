import CoreKit
import Foundation

/// What a block can be turned into: a type, and for a heading whether it folds what is under it.
struct NoteBlockKind: Hashable {

    let type: NoteEditorBlockType
    var toggle = false

    // MARK: - Groups
    struct Group {

        let titleKey: String.LocalizationValue
        let kinds: [NoteBlockKind]
    }

    /// A page is made only where the note offers subpages.
    static func groups(offersSubpages: Bool) -> [Group] {
        [
            Group(
                titleKey: "notes.style.text",
                kinds: [.init(type: .text), .init(type: .heading1), .init(type: .heading2), .init(type: .heading3)]
            ),
            Group(
                titleKey: "notes.style.lists",
                kinds: [.init(type: .bullet), .init(type: .number), .init(type: .todo), .init(type: .toggle)]
            ),
            Group(
                titleKey: "notes.style.toggles",
                kinds: [NoteEditorBlockType.heading1, .heading2, .heading3].map { .init(type: $0, toggle: true) }
            ),
            Group(
                titleKey: "notes.style.blocks",
                kinds: offersSubpages ? [.init(type: .quote), .init(type: .page)] : [.init(type: .quote)]
            )
        ]
    }

    // MARK: - Name
    var titleKey: String.LocalizationValue {
        switch (type, toggle) {
        case (.heading1, true): "notes.type.toggleHeading1"
        case (.heading2, true): "notes.type.toggleHeading2"
        case (.heading3, true): "notes.type.toggleHeading3"
        case (.text, _): "notes.type.text"
        case (.heading1, _): "notes.type.heading1"
        case (.heading2, _): "notes.type.heading2"
        case (.heading3, _): "notes.type.heading3"
        case (.bullet, _): "notes.type.bullet"
        case (.number, _): "notes.type.number"
        case (.todo, _): "notes.type.todo"
        case (.toggle, _): "notes.type.toggle"
        case (.quote, _): "notes.type.quote"
        case (.page, _): "notes.type.page"
        }
    }

    var title: String { String(localized: titleKey, bundle: .module) }

    var symbol: String {
        switch (type, toggle) {
        case (.heading1, true), (.heading2, true), (.heading3, true), (.toggle, _): "chevron.right.square"
        case (.text, _): "text.alignleft"
        case (.heading1, _): "1.square"
        case (.heading2, _): "2.square"
        case (.heading3, _): "3.square"
        case (.bullet, _): "list.bullet"
        case (.number, _): "list.number"
        case (.todo, _): "checkmark.square"
        case (.quote, _): "text.quote"
        case (.page, _): "doc.text"
        }
    }

    /// What to type for it at the start of a line, shown beside it in the menu.
    var hint: String? {
        switch (type, toggle) {
        case (_, true), (.text, _), (.toggle, _), (.page, _): nil
        case (.heading1, _): "#"
        case (.heading2, _): "##"
        case (.heading3, _): "###"
        case (.bullet, _): "-"
        case (.number, _): "1."
        case (.todo, _): "[]"
        case (.quote, _): ">"
        }
    }

    /// Other words that find it in the menu, in both languages of the app.
    var aliases: [String] {
        switch (type, toggle) {
        case (.heading1, true): ["toggle h1", "prepinaci h1", "sbalovaci nadpis"]
        case (.heading2, true): ["toggle h2", "prepinaci h2", "sbalovaci nadpis"]
        case (.heading3, true): ["toggle h3", "prepinaci h3", "sbalovaci nadpis"]
        case (.text, _): ["paragraph", "plain", "odstavec"]
        case (.heading1, _): ["h1", "title", "heading", "nadpis"]
        case (.heading2, _): ["h2", "subtitle", "heading", "nadpis"]
        case (.heading3, _): ["h3", "heading", "nadpis"]
        case (.bullet, _): ["bullet", "list", "odrazka", "ul"]
        case (.number, _): ["numbered", "ordered", "ol", "cislo"]
        case (.todo, _): ["todo", "task", "check", "zaskrtavaci", "ukol"]
        case (.toggle, _): ["toggle", "fold", "sbalit", "rozbalit"]
        case (.quote, _): ["quote", "citat", "blockquote"]
        case (.page, _): ["page", "subpage", "stranka", "podstranka"]
        }
    }
}
