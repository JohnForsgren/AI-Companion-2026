# Browser checks (Python Playwright, fake microphone)

Not part of `npm test`. Run them where Python Playwright + Chromium exist (the cloud workspace has them):

    node scripts/dev-mock.js 8799 &
    python3 test/ui/flow_check.py        # text + voice + "show me" flow, screenshots to /tmp
    python3 test/ui/recording_check.py   # crash-safe recording: reload mid-recording, failed upload + retry, segments
    python3 test/ui/hold_to_talk_check.py  # hold mic / tap-pause-done / hold Space
    python3 test/ui/unsent_text_check.py   # typed message: server error → offered after reload; unreachable → sent automatically
    python3 test/ui/missing_details_check.py  # detail guard notice + "add the original sentences"
    python3 test/ui/offline_outbox_check.py   # offline: text + recording queued, sent automatically when back online
    python3 test/ui/voice_fallback_check.py    # spoken replies fall back to the device voice; device-voice setting
    python3 test/ui/editor_conflict_check.py   # open edit survives a reply; stale save refused (409), text kept
    python3 test/ui/lost_response_check.py     # response lost after the server processed it: resend is deduplicated
    python3 test/ui/outbox_context_check.py    # queued message keeps its context (meeting mode, project)
    python3 test/ui/concurrent_send_check.py   # message made while another is processing waits its turn; double mic press = one recorder
    python3 test/ui/lookup_check.py            # web lookup: sources under the reply, Shown panel, 'Add to project as AI note' ({AI: …} only)
    python3 test/ui/unsure_check.py            # 'Check unsure facts': suggestions with sources, accepted one added as {AI: checked: …}
    python3 test/ui/phone_layout_check.py      # phone: page fits the screen, mic stays at the bottom, newest reply visible (+ desktop)
    python3 test/ui/task_tick_edge_check.py    # ticking: CRLF / lone CR / numbered items, quick taps, double tap, editor opened mid-save
    python3 test/ui/markdown_inline_check.py   # code spans literal, link URLs never rewritten by markers
    python3 test/ui/mic_level_check.py         # level bar, near-silent recording not sent, Settings → Microphone (choice kept, Test verdict); fake tone + silent mic

`recording_check.py` simulates a transcription outage by creating `/tmp/aic-fail-transcribe` (the mock server returns 500 while it exists).

Some checks count the mock's fake transcription parts ("part 2"), so start a fresh `dev-mock.js` before `hold_to_talk_check.py` and `recording_check.py` if other checks already ran against it.
