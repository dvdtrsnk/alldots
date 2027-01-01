# Corrections of sp-c37a726b-d5ef-4493-a52a-6b55e7d4844c

## The question before leaving keeps the recorder (2027-01-01, request 242)

**Question.** The thread that carries out the issue found that the Back button of the page Recordings hands the question before leaving a closure that holds the page, and with it the recorder: `leaving.ask { dismiss() }`. The page owns that question, so the three hold each other while the question is open. Does the issue cover it, and does another screen do the same?

**Rejected.** *Leaving it*: the question drops the closure when it is answered and when its view disappears. Whether a window the system discards tells the view so is not known without a device. If it does not, the recorder stays, and with one microphone in the app every Start is refused until the app ends. *Naming `EventSheet.swift` too*: see below.

**Decision.** By the controller, which ordered the correction on 2027-01-01; the owner was not asked. The Task stays as it is: that nothing holds a recorder but its screen is a criterion already, and the closure breaks it. *Touches* lacked the file.

The sheet of an event asks in the same way, and its closure holds the sheet. It is not the same fault. The recorder belongs to `MeetingScreen` inside the sheet, and neither the sheet nor what it refers to holds that screen: the question knows the recorder only weakly, and the navigator of the sheet keeps destinations, not screens. The close of the Podrobnosti goes through the same question and holds their screen, which has no recorder. No other screen of the iPhone and iPad has a recorder. This was read in the code and not tried.

The decision record of this issue says that nothing in the code was found that holds a screen that went. That was wrong for this one place.

Exact changes:

- Touches: ````` - `mobile/apple/Modules/Features/Recordings/` (`RecorderPanel.swift`, the String Catalog, its tests) ````` became ````` - `mobile/apple/Modules/Features/Recordings/` (`RecorderPanel.swift`, `RecordingsScreen.swift`: the question before leaving captures only the dismiss action, the String Catalog, its tests) `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
