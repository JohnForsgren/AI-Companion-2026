#!/usr/bin/env python3
"""Writes SCHEDULE.html in the AI Companion folder: every planned unattended run, when the
laptop wakes, the latest time it goes back to sleep, and what happened.

Data: Claude Wake's files in the Framegrid repo (.git/claude/continuations.json + wake-status.json).
Since 2026-12-08 the runs only have the AI Companion folder attached, so that data is usually not
readable; then the runs come from the scheduled task's fixed grid (RUN_GRID below). Either way, each
past run is marked worked / no work by the commits pushed in its time window (read from the run's own
clone, ~/work/ai-companion, if present: AGENTS.md says never to run git in the owner's folder).
Run by each session at the end (and any time by hand). Read-only except for SCHEDULE.html.
Usage: python3 scripts/schedule-status.py [path-to-ChatJoy_Image_Generator] [--git <clone>]
"""
import html
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARGS = sys.argv[1:]
GIT = os.path.expanduser('~/work/ai-companion')
if '--git' in ARGS:
    i = ARGS.index('--git')
    GIT = ARGS[i + 1] if i + 1 < len(ARGS) else GIT
    ARGS = ARGS[:i] + ARGS[i + 2:]
REPO = ARGS[0] if ARGS else os.path.join(os.path.dirname(HERE), 'ChatJoy_Image_Generator')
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


# Scheduled task "AI Companion: build session every 5h": CRON_TZ=Europe/Berlin 31 2,7,12,17,22 * * *,
# from the first run (02:31 on 2026-12-08, the earlier 2-folder task had the same grid) until the build window ends (2026-12-10 23:00 Berlin).
RUN_GRID = {'hours': (2, 7, 12, 17, 22), 'minute': 31, 'first': '2026-12-08T02:31:00+01:00', 'end': '2026-12-10T23:00:00+01:00'}


def grid_entries():
    """Planned runs from the scheduled task's grid, shaped like Claude Wake entries."""
    first, end = parse(RUN_GRID['first']), parse(RUN_GRID['end'])
    out = []
    day = berlin(first).replace(hour=0, minute=0, second=0, microsecond=0)
    while day <= end:
        for h in RUN_GRID['hours']:
            fire = day.replace(hour=h, minute=RUN_GRID['minute'])
            if first <= fire <= end:
                out.append({'id': '', 'fireAt': fire.astimezone(timezone.utc).isoformat(), 'wakeLeadMinutes': 5,
                            'keepAwakeUntil': (fire + timedelta(minutes=120)).astimezone(timezone.utc).isoformat(), 'status': 'grid'})
        day += timedelta(days=1)
    return out


def commits_between(start, end):
    """Commit times in [start, end) from the run's clone, or None if no clone is readable."""
    if not os.path.isdir(os.path.join(GIT, '.git')):
        return None
    try:
        out = subprocess.run(['git', '-C', GIT, 'log', '--all', f'--since={start.isoformat()}', f'--until={end.isoformat()}', '--format=%cI'],
                             capture_output=True, text=True, timeout=20, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return [t for t in out.split() if t]


def main():
    entries = [e for e in load('continuations.json', {}).get('entries', []) if str(e.get('note', '')).startswith(NOTE_PREFIX)]
    source = 'Claude Wake'
    if not entries:
        entries = grid_entries()
        source = 'scheduled-task grid (Claude Wake data not attached to these runs)'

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
        commits = commits_between(fire, until) if fire and until and fire < now else None
        if st == 'grid':
            if not fire or fire > now:
                label, cls = 'Planned', 'planned'
            elif commits is None:
                label, cls = ('Running now' if until and now < until else 'Past (no clone to check commits)'), 'running'
            elif commits:
                label, cls = (f'Running now ({len(commits)} commits so far)' if until and now < until else f'Worked ({len(commits)} commits)'), ('running' if until and now < until else 'done')
            else:
                label, cls = ('Running now' if until and now < until else 'No work (no commits: usage limit or laptop asleep?)'), ('running' if until and now < until else 'missed')
        elif st == 'done':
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
        detail = f"{len(commits)} commits pushed" if commits and st != 'grid' else ''
        if w.get('lastWakeEvent'):
            detail = f"woke {fmt(parse(w.get('lastWakeEvent')))}"
        if w.get('releasedAt'):
            detail += f"{', ' if detail else ''}released {fmt(parse(w.get('releasedAt')))}"
        rows.append(
            f"<tr class='{cls}'><td>{fmt(fire)}</td><td>{fmt(fire - timedelta(minutes=lead) if fire else None)}</td>"
            f"<td>{fmt(until)}</td><td>{html.escape(label)}</td><td>{html.escape(detail)}</td><td><code>{html.escape(e.get('id', ''))}</code></td></tr>"
        )
    upcoming = [e for e in entries if e.get('status') in ('pending', 'grid') and parse(e.get('fireAt')) and parse(e.get('fireAt')) > now]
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
<p style="color:#888;font-size:12px">Source: {html.escape(source)}; commits from {html.escape(GIT)}. Background: tools/RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md.</p>
</body></html>"""
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(page)
    print(f'Wrote {OUT}: {len(rows)} runs, next {nxt}')


if __name__ == '__main__':
    main()
