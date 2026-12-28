import CoreKit

// MARK: - Showing
extension RecordingsState {

    /// Whether the screen carries the recorder and the import of a file. A member of a space who can only read has
    /// neither, unless `recorder` still has a take or a file in hand, which only the recorder's own controls can end.
    func showsRecorder(_ recorder: RecorderState) -> Bool {
        !readOnly || recorder.holdsATake
    }
}
