import CoreKit
import NoteEditor
import SwiftUI

// MARK: - Preview content
extension ItemDetailsState {

    /// The note editor of a preview's description: its text as one block.
    @MainActor
    static func previewNote(_ source: NoteEditorSource) -> any NoteEditorScreenModel {
        let text = if case .text(let markdown) = source { markdown } else { "" }
        return ScriptedNoteEditorScreenModel(state: NoteEditorState(
            phase: .content,
            blocks: [NoteEditorBlock(id: "b1", type: .text, runs: text.isEmpty ? [] : [NoteEditorRun(text)])],
            maxIndent: 5
        ))
    }

    /// The invitee picker of a preview, before anything is typed.
    @MainActor
    static func previewInvitees(_ invitesByMail: Bool) -> any InviteePickerScreenModel {
        ScriptedInviteePickerScreenModel(state: InviteePickerState())
    }

    /// The canonical task of the boards, for previews.
    static var previewTask: ItemDetailsState {
        ItemDetailsState(
            phase: .content,
            kind: .task,
            title: "Odeslat fakturu",
            description: "Fakturu za září poslat Karlovi.",
            flagged: true,
            reminder: .alarm,
            date: IsoDay.today(),
            timeFrom: "14:00",
            timeTo: "15:30",
            lengthMinutes: 90,
            project: ProjectRef(id: "p1", title: "Účetnictví a faktury"),
            people: [EntityRef(id: "u1", title: "Karel Zlatý")],
            files: [EntityRef(id: "f1", title: "Faktura_2026-10.pdf")],
            projectLink: ValueLink(state: .inherited, sourceTitle: "Schůzka s účetní")
        )
    }

    static var previewEvent: ItemDetailsState {
        ItemDetailsState(
            phase: .content,
            kind: .event,
            title: "Schůzka s klientem",
            place: "Kancelář, Karlín",
            date: IsoDay.today(),
            timeFrom: "10:00",
            timeTo: "11:30",
            lengthMinutes: 90,
            project: ProjectRef(id: "p2", title: "Web pro klienta"),
            people: [EntityRef(id: "u2", title: "Petr Novák")],
            company: EntityRef(id: "c1", title: "Novák Web s.r.o.")
        )
    }
}
