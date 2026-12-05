/// The two pages of an event's sheet, which a switch at the top of the sheet moves between: the Podrobnosti that set
/// the event (its title, place, dates, people and project), and the event's own page with its notes, recordings and
/// transcripts and the tasks it holds.
enum EventSheetPage: Hashable {

    case details
    case page
}
