#!/usr/bin/env python3
"""Where the music was when each part started, in the DOSBox-X runs of tools/blocksnap.py.

    python3 -I tools/startrows.py > tests/data/dosbox_starts.json     (reads build/snap_*, build/blocksnap*.log)

A snapshot holds the music driver (block 0, 32 bit part) as well as the part.  The driver keeps its order
at 0x3280 of block 0, its row at 0x327d and, at 0x327b, how many of the row's ticks are left; the part's own interrupt
count is the word before its handler.  So a snapshot says which row was playing how many interrupts
after the part's start, whatever the host's clock did meanwhile (the emulator stands still while it is read).
"""
import json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLOCK0 = 0x8270  # where the loader sits in the guest's memory in all these runs
PART = 0xf8b0    # segment 0xf8b
ISR = {1: 0x20, 2: 0x1a21, 3: 0x1a43, 4: 0x1420, 5: 0x15d7, 6: 0x17ee, 7: 0x1a47}
RUNS = [('snap_b4', 'blocksnap4.log', 0), ('snap_first', 'blocksnap.log', 0), ('snap_late', 'blocksnap_late.log', 2)]

runs = []
for snap, log, extra in RUNS:
    text = open(os.path.join(ROOT, 'build', log)).read()
    run = {'run': snap, 'extraFreezes': extra, 'parts': []}
    for m in re.finditer(r'block (\d) starts at ([\d.]+)s.*?(?=\nblock \d starts|\Z)', text, re.S):
        n = int(m.group(1))
        end = re.search(r'vector -> f000:fea5 at ([\d.]+)s', m.group(0))
        mem = open(os.path.join(ROOT, 'build', snap, 'block%d.mem' % n), 'rb').read()
        assert mem.find(b'ProTracker for GUS replay routine') > BLOCK0
        c = PART + ISR[n] - 2
        run['parts'].append({
            'block': n, 'order': mem[BLOCK0 + 0x3280], 'row': mem[BLOCK0 + 0x327d], 'left': mem[BLOCK0 + 0x327b],
            'interrupts': mem[c] | mem[c + 1] << 8,
            'wallStart': float(m.group(2)), 'wallEnd': float(end.group(1)) if end else None})
    runs.append(run)
json.dump(runs, sys.stdout, indent=1)
print()
