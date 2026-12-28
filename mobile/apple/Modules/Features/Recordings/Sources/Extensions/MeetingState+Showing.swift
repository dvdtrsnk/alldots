import CoreKit

// MARK: - Showing
extension MeetingState {

    /// Whether the page of the event lists its recordings, with the way to record or import one. They belong to the
    /// Transcripts app module and are left out while it is switched off. A member who can only read sees them but has
    /// no way to record or import one.
    var showsRecordings: Bool { transcriptsEnabled }

    /// Whether the page carries the recorder. It belongs to the Transcripts app module and is left out while that is
    /// switched off, unless `recorder` has a take or a file in hand, which only the recorder's own controls can end: a
    /// take that is open, a file on its way, a file that failed to upload and is kept on the device. A recorder that
    /// failed without a file, or that is idle, only offers a new take, so it goes.
    func showsRecorder(_ recorder: RecorderState) -> Bool {
        (transcriptsEnabled && offersChanges) || recorder.holdsATake
    }

    /// Whether the page offers to record, import, add a task or finish one. A member of a space who can only read
    /// has none of it.
    var offersChanges: Bool { !readOnly }

    /// The organizer and the attendees of a shared project's meeting who are not among `people`, by name or address,
    /// each once. A meeting of one's own lists its people alone.
    var invitedNames: [String] {
        guard inSpace, let attendance else { return [] }
        let organizer = attendance.organizer.flatMap { $0.name ?? $0.address }
        let listed = Set(people.map(\.name))
        let attendees = attendance.attendees.filter { !people.map(\.id).contains($0.personId ?? "") }
            .map { $0.name ?? $0.address }
        var seen = listed
        return ([organizer] + attendees).compactMap(\.self).filter { seen.insert($0).inserted }
    }
}

// MARK: - Take in hand
extension RecorderState {

    /// Whether a take is open, its file is on its way, or a file that failed to upload is kept on the device.
    var holdsATake: Bool { busy || problem == .uploadFailed }
}
