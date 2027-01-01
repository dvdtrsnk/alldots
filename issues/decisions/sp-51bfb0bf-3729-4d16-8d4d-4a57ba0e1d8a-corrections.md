# Corrections of sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a

## Four more files, and when the screen of a new task closes (2027-01-01, request 237)

**Question.** The thread that carries out the issue found that the Task needs four files *Touches* does not name, and that one case of the criterion *The work of a screen* cannot be met as written. Is that so?

**Rejected.** *Keeping the making of the task alive after the screen closed*, so that the case holds as written: it changes what closing the screen does, which the Task does not ask for.

**Decision.** By the controller, which approved the corrected text on 2027-01-01; the owner was not asked. The Task stays as it is.

- `FlowHost.kt` holds the scope in which the flows of a screen start their writes, those that outlive the screen included. `WakeViewModelFactory.kt` and `WorkViewModelFactory.kt` make the ViewModels that ask for the account signed in, and pass them the way to ask. `SleepSDK.kt` makes the wake settings.
- `HttpMeetingRepository.addTask` puts a task into its event under `NonCancellable` only once the task is made. Closing the screen while it is being made ends the work, so no request for the event follows that could carry the wrong session.

Exact changes:

- Touches, presentation: ````` `WakeSettingsViewModel.kt`, `AppPreferencesSync.kt` with its factory) ````` became ````` `WakeSettingsViewModel.kt`, `AppPreferencesSync.kt` with its factory, `FlowHost.kt`, `WakeViewModelFactory.kt`, `WorkViewModelFactory.kt`) `````
- Touches, umbrella: ````` (`HomeSDK.kt`, `DevicePushSDK.kt`) ````` became ````` (`HomeSDK.kt`, `DevicePushSDK.kt`, `SleepSDK.kt`) `````
- Acceptance criteria, *The work of a screen*, the last case: ````` both also with the screen closed meanwhile. ````` became ````` both also with the screen closed meanwhile; for the event of a new task the screen closes once the task is made. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
