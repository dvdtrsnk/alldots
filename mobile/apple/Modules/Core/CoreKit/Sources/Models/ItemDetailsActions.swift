public enum ItemDetailsAction: Equatable, Sendable {

    case retry
    case dismissNotice
    /// Loads the projects and people a person can pick, once.
    case loadChoices
    /// Brings what `bring` asks about into the shared project and adds the copy.
    case confirmBring
    /// Writes the person's own link instead, which only they see.
    case linkOnlyForMe
    case dismissBring
    /// Narrows the projects to pick from to those whose path ("Parent > Child") holds the text, ignoring case.
    case searchProjects(String)
    case searchOwnPeople(String)
    /// `shown` is what the field showed when typing began, `nil` when it is the title the sheet shows; the same holds
    /// for the other texts that are written when their field is left.
    case setTitle(String, shown: String? = nil)
    case toggleDone
    /// The quick second tap on the check mark: the task will not be done.
    case skip
    case setDescription(String, shown: String? = nil)
    case setPlace(String, shown: String? = nil)
    case setFlagged(Bool)
    /// How a task reminds of itself at its time; an event and a task without a day ignore it.
    case setReminder(TaskReminder)
    /// A new day; `nil` removes the day (and so the times) of a task. An event always has a day.
    case setDate(String?)
    /// The start switch of a task: on starts at 9:00, off removes start and end.
    case setTimed(Bool)
    /// The end switch of a task: on ends half an hour after the start, off removes the end.
    case setEnded(Bool)
    case setTimeFrom(String)
    case setTimeTo(String)
    /// The all-day switch of an event.
    case setAllDay(Bool)
    /// A preset; `custom` is set with `setRepeatRule`.
    case setRepeat(TaskRepeat)
    /// A rule the person composed in the custom repeat editor, which opened on the `repeatRevision` of the state; `nil`
    /// for the repeat shown.
    case setRepeatRule(RepeatRule, revision: Int? = nil)
    /// Moves a repeating task to its next day without keeping this one, unlike `skip` (won't do).
    case skipOccurrence
    /// Tracks the repeating task as a habit, or stops; a task that does not repeat starts repeating every day.
    case setHabit(Bool)
    /// The last day of a repeating event's series; `nil` repeats it without an end.
    case setSeriesEnd(String?)
    /// The answer to `askingScope`: the change waiting for it is for this occurrence alone or the later ones too.
    case applyScope(CalendarChangeScope)
    /// The question of `askingScope` was cancelled: the change waiting for it is dropped.
    case cancelScope
    /// `nil` is no project.
    case selectProject(String?)
    case togglePerson(String)
    case removeFile(String)
    /// Assigns a task of a space to exactly these members (user ids), from the member picker; none clears it. `shown`
    /// are the ones the picker opened with.
    case setAssignees([String], shown: [String]? = nil)
    /// Minutes before its start an event alerts, the member's own for an event of a space; `nil` is no alert.
    case setAlert(Int?)
    /// Minutes of travel before an event, the member's own for an event of a space; `nil` is none.
    case setTravel(Int?)
    /// The member's own answer to an event of a space; `nil` takes it back.
    case setResponse(EventResponse?)
    /// The member's private note on an event of a space.
    case setPrivateNote(String)
    /// Puts a task or event of a space in the member's day or takes it out of it, as the member's own choice.
    case setInMyDay(Bool)
    /// Stops the project or the people following their source.
    case unlink(LinkedValue)
    /// Makes the project or the people follow their source again.
    case relink(LinkedValue)
    /// A new start of an event on `date`, at `time` unless it is `nil`; the event lasts as long as it did, past
    /// midnight and over days too.
    case setStart(date: String, time: String?)
    /// A new end of an event on `date`, at `time` unless it is `nil`; it stays after the start. Without a `date` it is
    /// the first such time after the start, or on the last day of an event of a day or longer.
    case setEnd(date: String?, time: String?)
    /// The link of an event; empty is none.
    case setUrl(String, shown: String? = nil)
    /// Puts an event on the calendar.
    case selectCalendar(String)
    /// Moves the item to the trash.
    case delete
    /// Deletes an occurrence of a repeating event and every later one.
    case deleteFollowing
    /// Answers an event's meeting: with `onlyOccurrence` this occurrence of a recurring event alone, else the whole
    /// meeting. An event that is not recurring is always answered whole.
    case answerAttendance(AttendanceReply, onlyOccurrence: Bool)
    /// Invites people to an event's meeting: with `onlyOccurrence` this occurrence of a recurring event alone, else
    /// all its events. `mailboxId` is the mailbox an event that invites by mail sends the invitations from.
    case invite([Invitee], onlyOccurrence: Bool, mailboxId: String?)
    /// Removes the attendee with the address, with `onlyOccurrence` from this occurrence alone.
    case removeAttendee(address: String, onlyOccurrence: Bool)
    /// Reads the tasks below the task and keeps following them; details that never ask show none.
    case loadSubtasks
    /// A new task below the task, on its day and in its project; a blank title adds nothing.
    case addSubtask(String)
    /// Finishes a task below the task, or opens a closed one again.
    case toggleSubtask(taskId: String)
    /// Opens the People item of an attendee.
    case openPerson(String)
    /// Reads the projects of the space, which the share sheet picks one of.
    case loadShareProjects(spaceId: String)
    /// Moves the personal event into the space, under its project when there is one; with `privateDetails` the space
    /// keeps neither the description nor the link.
    case shareToSpace(spaceId: String, projectId: String?, privateDetails: Bool)
    /// Closes the message of the sharing state's refusal.
    case dismissShareRefusal
    /// Merges the personal event into the space event of the proposal.
    case acceptMerge(proposalId: String)
    /// Keeps the personal event and the space event of the proposal apart.
    case dismissMerge(proposalId: String)
    /// Closes the message of the merge state's refusal.
    case dismissMergeRefusal
    /// Moves the item the shown offer is about to the other tenant.
    case confirmMove
    /// Takes down what is shown of a move.
    case dismissMove
}

public enum ItemDetailsEffect: Equatable, Sendable {

    /// The item is in the trash: the sheet closes.
    case deleted
    /// Shows the People item `personId`.
    case showPerson(personId: String)
    /// The personal event moved or was merged into the space, where it is the event `eventId`: the sheet closes.
    case sharedToSpace(spaceId: String, eventId: String)
    /// The item is in another tenant now, `spaceId` `nil` for the personal one: the sheet is replaced.
    case moved(itemId: String, spaceId: String?)
}
