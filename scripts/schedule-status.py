#!/usr/bin/env python3
"""Writes SCHEDULE.html in the AI Companion folder: every planned unattended run, when the
laptop wakes, the latest time it goes back to sleep, and what happened.

Data: Claude Wake's files in the Framegrid repo (.git/claude/continuations.json + wake-status.json).
Run by each session at the end (and any time by hand). Read-only except for SCHEDULE.html.
Usage: python3 scripts/schedule-status.py [path-to-ChatJoy_Image_Generator]
"""
import html
import json
import os
import sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(HERE), 'ChatJoy_Image_Generator')
if not os.path.isdir(REPO):  # device-shell mount layout
    REPO = os.path.expandvars('$HOME/mnt/ChatJoy_Image_Generator')
CLAUDE_DIR = os.path.join(REPO, '.git', 'claude')
OUT = os.path.join(HERE, 'SCHEDULE.html')
NOTE_PREFIX = 'AI Companion run'


def load(name, default):
    try:
        with open(os.path.join(CLAUDE_DIR, name), encoding='utf-8-sig') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def parse(ts):
    if not ts:
        return None
    try:
        return datetime.fromisoformat(str(ts).replace('Z', '+00:00')[:32])
    except ValueError:
        return None


def berlin(dt):
    # Europe/Berlin is UTC+1 in December (no DST); avoids needing tzdata on Windows.
    return dt.astimezone(timezone(timedelta(hours=1))) if dt else None


def fmt(dt):
    return berlin(dt).strftime('%a %d %b %H:%M') if dt else '-'


def main():
    entries = [e for e in load('continuations.json', {}).get('entries', []) if str(e.get('note', '')).startswith(NOTE_PREFIX)]
    status = load('wake-status.json', {})
    now = datetime.now(timezone.utc)
    rows = []
    for e in sorted(entries, key=lambda x: x.get('fireAt', '')):
        fire = parse(e.get('fireAt'))
        lead = int(e.get('wakeLeadMinutes') or 5)
        until = parse(e.get('keepAwakeUntil'))
        # Forced sleep (scripts/windows/sleep-schedule.ps1) runs 90 min after each run starts.
        if fire and until:
            until = min(until, fire + timedelta(minutes=90))
        w = status.get(e.get('id'), {})
        st = e.get('status', 'pending')
        if st == 'done':
            label, cls = 'Done', 'done'
        elif st == 'cancelled':
            label, cls = 'Cancelled', 'cancelled'
        elif w.get('workerStartedAt'):
            label, cls = ('Running now' if until and now < until else 'Woke, not marked done'), 'running'
        elif fire and now > fire + timedelta(minutes=30):
            label, cls = 'Missed? (no wake logged)', 'missed'
        elif w.get('state') == 'registered':
            label, cls = 'Planned (wake timer set)', 'planned'
        else:
            label, cls = 'Planned (timer not set yet, PC must be awake ~3 min)', 'pending'
        detail = ''
        if w.get('lastWakeEvent'):
            detail = f"woke {fmt(parse(w.get('lastWakeEvent')))}"
        if w.get('releasedAt'):
            detail += f"{', ' if detail else ''}released {fmt(parse(w.get('releasedAt')))}"
        rows.append(
            f"<tr class='{cls}'><td>{fmt(fire)}</td><td>{fmt(fire - timedelta(minutes=lead) if fire else None)}</td>"
            f"<td>{fmt(until)}</td><td>{html.escape(label)}</td><td>{html.escape(detail)}</td><td><code>{html.escape(e.get('id', ''))}</code></td></tr>"
        )
    upcoming = [e for e in entries if e.get('status') == 'pending' and parse(e.get('fireAt')) and parse(e.get('fireAt')) > now]
    nxt = fmt(parse(min(upcoming, key=lambda x: x['fireAt'])['fireAt'])) if upcoming else 'none'
    page = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>AI Companion: planned sessions</title>
<style>body{{font-family:Segoe UI,system-ui,sans-serif;margin:24px;color:#222;max-width:1100px}}table{{border-collapse:collapse;width:100%}}
td,th{{padding:6px 10px;border-bottom:1px solid #ddd;text-align:left;font-size:14px}}th{{background:#f3f3f3}}
tr.done td{{color:#2a7a2a}}tr.cancelled td{{color:#999;text-decoration:line-through}}tr.missed td{{color:#b00020}}tr.running td{{color:#0055cc;font-weight:600}}
.box{{background:#f6f8fb;border:1px solid #dde3ee;border-radius:8px;padding:12px 16px;margin:16px 0}}code{{font-size:12px}}</style></head><body>
<h1>AI Companion: planned unattended sessions</h1>
<p>Page generated {fmt(now)} (Berlin time). <b>Next run: {nxt}</b>. Reload after each run; every session refreshes this page at the end.</p>
<table><tr><th>Claude session starts</th><th>Laptop wakes</th><th>Laptop sleeps again (latest)</th><th>Status</th><th>What happened</th><th>Wake id</th></tr>
{''.join(rows) or '<tr><td colspan=6>No AI Companion runs planned.</td></tr>'}</table>
<div class="box"><b>How to control it</b><ul>
<li><b>Pause or stop all runs:</b> Claude app, under Scheduled tasks → "AI Companion: build session every 5h" → pause or delete. (The laptop would still wake at the times above; ask Claude to cancel the wake entries too.)</li>
<li><b>Skip one run or change times:</b> tell Claude, e.g. "cancel the AI Companion run on Tue 12:31". It cancels the wake entry with <code>scripts/claude-wake.sh cancel &lt;id&gt;</code> in the Framegrid repo.</li>
<li><b>Laptop sleep:</b> a forced sleep runs 90 min after each run starts (scripts/windows/sleep-schedule.ps1; skipped if someone used the PC in the last 5 min). It may sleep earlier if the run finishes and Windows idles.</li>
<li><b>Live Windows view:</b> in PowerShell, from the Framegrid repo: <code>.\\tools\\Claude-Wake\\ClaudeWake.ps1 -Mode Status</code></li>
<li>Keep the laptop <b>plugged in</b> (wake timers are off on battery) and the Claude app open.</li></ul></div>
<p style="color:#888;font-size:12px">Source: Claude Wake ({html.escape(CLAUDE_DIR)}). Background: tools/RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md.</p>
</body></html>"""
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(page)
    print(f'Wrote {OUT}: {len(rows)} runs, next {nxt}')


if __name__ == '__main__':
    main()
