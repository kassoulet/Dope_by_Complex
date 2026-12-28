# DOPE — COMPLEX (The Gathering 95) — in the browser

<!-- screenshots -->
<p align="center">
<a href="https://kassoulet.github.io/Dope_by_Complex/web/"><img src="figures/screenshots/1.webp" width="24%" alt="Screenshot 1 of the web port"></a>
<a href="https://kassoulet.github.io/Dope_by_Complex/web/"><img src="figures/screenshots/2.webp" width="24%" alt="Screenshot 2 of the web port"></a>
<a href="https://kassoulet.github.io/Dope_by_Complex/web/"><img src="figures/screenshots/3.webp" width="24%" alt="Screenshot 3 of the web port"></a>
<a href="https://kassoulet.github.io/Dope_by_Complex/web/"><img src="figures/screenshots/4.webp" width="24%" alt="Screenshot 4 of the web port"></a>
</p>

Pictures of the web port. [Play it in the browser](https://kassoulet.github.io/Dope_by_Complex/web/).
<!-- /screenshots -->

A browser version of the 1995 DOS demo *DOPE* by Complex (jmagic, jugi, reward),
made by taking `DOPE.EXE` apart.  Everything runs from the demo's own files:
`DOPE.EXE` (RNC packed) and `DOPE.MOD`.

* **part 1** (the first 38 s) is *transcoded*: its picture and palette tables
  are read out of the unpacked block and the frames are written directly,
  pixel-exact against DOSBox-X on 11 of 15 captured frames;
* **parts 2 to 7** are JavaScript **ports** (`web/js/ports/`): the effects rewritten
  from the machine code, each checked against the original code byte for byte, frame
  by frame, in a lock step (`docs/PORTING.md`).  Parts 2, 3, 5, 6 and 7 share one 3D
  engine in five slightly different copies (`docs/ENGINE.md`); each part has its own
  study, `docs/PORT2.md` ... `docs/PORT7.md`;
* the **music** is `DOPE.MOD` (28 channels) played by **libopenmpt**
  (WebAssembly, `web/vendor/`) with its 8 tap sinc interpolation, at the sound
  card's rate, rendered on the audio thread (an AudioWorklet); the song clock is
  the number of audio frames it has rendered and drives every picture, so pause
  and seek move both.

The page has pause and seek, shows the picture at 4:3 (mode 13h pixels are 1.2x
taller than wide), and explains the process; `web/writeup.html` is the write-up
of the original's best assembly tricks.

The player has an optional **CRT** checkbox (key `C`, remembered in localStorage, default off): a CSS
overlay with one dark scanline per source row (200) and a faint vignette. To avoid moire the display
is snapped to k*200 device pixels high (k = whole device pixels per source row, width follows the
4:3 / 16:10 aspect button); if k < 2 the box is greyed out. Display only, pixel data untouched.

## Run

```
python3 -m http.server 8000
# then open http://localhost:8000/web/
```

Click the canvas to start.  Space pauses, left/right seek 5 s, `j`/`l` 10 s, Home restarts.

| url | what |
|-----|------|
| `/web/` | the whole demo, 7:39, then it loops |
| `/web/?vm=1` | part 1 on its own |
| `/web/?autostart=1` | start without a click (used by the headless checks) |
| `/web/?t=200` | pin the picture at 200 s (one frame, no audio) |
| `/web/part1test.html` | part 1 in the browser: prints the frame digest and canvas mismatches |

`.github/workflows/pages.yml` publishes the site (`web/`, `DOPE.EXE`, `DOPE.MOD`) to GitHub Pages.

## How the page runs a part

* The loader's work is reproduced by `web/js/ports/image.js`: the block is placed at segment
  `0xf8b` in a 1 MB memory image and its 23-28 relocated words get `+ segment - 0x10`.  The
  relocation lists are data in `web/data/parts.json`, **measured**
  by diffing a DOSBox-X snapshot of each part at its start against its block
  (`tools/blocksnap.py`, `tools/relocdiff.py`).  A port reads the demo's own tables, pictures
  and scripts out of that image.
* A part's clock is its own INT 8 at 70 Hz; the page drives each port from the audio clock
  (`TICK_HZ = 70.086`).  Playing and seeking are the same thing: `advanceTo(tick)` leaves the port with the
  picture of that tick.  The ports run in a Web Worker (`web/js/emuworker.js`), which makes **one picture
  per tick, 70.086 a second**, two ticks ahead; the page shows each when its tick comes.  This is the only rate.
* A part that continues on the previous screen (4, 5, 6) starts from the previous port's end state,
  which the worker computes by running that port to its end (`endScreen`).
* **When a part starts**: `web/js/timeline.js`.  Nothing in the original waits for the music: the loader starts the
  module, then loads and runs one part after the other.  So a part lasts what its script says, and the loader's pause
  comes after it (`ticks` and `pause` in `parts.json`; "Part lengths and pauses" below).

## The oracle

The ports are checked against the original's own code, run in an x86 interpreter with a model of
the VGA card (`tools/vm/`: `x86.js`, `vga.js`, `machine.js`, a dynamic recompiler `jit.js`, and
`partvm.js`, which builds a part the way the loader did).  It is not part of the page.

* The interpreter was checked against Unicorn (QEMU's CPU) instruction by instruction:
  `tools/difftrace2.mjs` dumps a run, `tools/diffcheck2.py` replays it.  It found `shld`/`shrd imm8`
  run as byte ops, rotate flags, `imul` overflow flags and string-instruction pointers stepping as
  32 bit registers.
* The recompiler (31 to 230 M instructions/s) is checked against the interpreter in lock step
  (`tests/test_jit.mjs`).
* `tools/oracle.mjs` runs one routine of the original on a copy of the machine (`callRoutine`);
  the lock step tests run a whole part beside its port.
* It is **not** pixel-compared against DOSBox: the original is not deterministic in the counter
  (the credit band up at counter 127 differed between two DOSBox runs).

## Picture rate: what is exact, what is not

The original's rate is **70.086 pictures a second** (mode 13h, one timer interrupt per vertical retrace), and that is
the only rate here.  On a machine that keeps up, parts 2, 3, 5, 6 and 7 make exactly one picture per tick (their
main loop waits for it); part 4 draws all the time, and what counts is the last picture of each tick.

Exact, with the code path the page uses (`advanceTo`), measured 2026-12-28 on the present code:

| part | pictures identical to the original's code at one per tick (64000 pixels + 768 DAC values) | jumps, skipped and repeated pictures identical to playing | ms per picture in node, mean / 99 % |
|---|---|---|---|
| 2 | 7296 of 7296 | 1760 of 1760 | 0.6 / 1.3 |
| 3 | 3605 of 3605 | 882 of 882 | 0.3 / 0.6 |
| 4 | 7430 of 7430 | 1740 of 1740 | 0.3 / 0.8 |
| 5 | 4480 of 4480 | 1091 of 1091 | 0.3 / 0.9 |
| 6 | 3990 of 3990 | 975 of 975 | 0.4 / 0.7 |
| 7 | 2100 of 2100 | 618 of 618 | 0.6 / 1.1 |

`node tests/test_rate.mjs original`, `node tests/test_rate.mjs jumps`.  "The original's code" is the interpreter described
above (The oracle), with the interrupt delivered where the main loop waits for it (part 4: between two draws).  The final fades of parts 5 and
6 and the last strip of part 7 are checked by `test_port3_run.mjs`, not here.

In Firefox (headless, muted, `node tests/test_firefox.mjs`, 2026-12-26, machine load 5 to 6): 60.0 to 60.3 new pictures/s on a 60 Hz screen in parts
2, 3, 4 (terrain), 6 and 7, out of 70 made by the worker; with `--hz 144` 70.0 to 70.3, so a faster screen changes nothing.  Fewer where
the original itself repeats a picture: part 1 scrolls one pixel every second tick, part 4's fire steps on every second tick, and part 5
moves slowly at the place measured.  56 of 56 checks in both, among them the canvas after jumps, while paused and in each of the six pauses between parts,
byte for byte the node picture of the tick shown.

Not exact, or a choice:

* **No motion is held back**: nothing in the original gets faster with the picture rate alone, except part 2's glow, and that takes one
  step per tick in the original too when it keeps up.  On a slower machine its trails lasted longer.
* **Part lengths and pauses**: next section.
* **A jump into part 2** replays up to 1,143 ticks when nothing is prepared: next section.
* A real card shows a picture while the program is still writing the next one (tearing); the page shows whole pictures.
* Nobody has listened to the audio in these tests, and no Chrome was run (`test_browser.mjs`, `test_page_ports.mjs` and `perf.mjs` need it).

## Jumps

Parts 3 to 7 can compute any picture almost alone.  Part 2's glow is made from the picture before, so a jump there replays the part from a place from which the
glow is known to come out right (`STARTS` in `part2.js`), or from a screen kept every 70 ticks by an earlier run.  Since 2026-12-28:

* the triangle routines, the vertices, the faces and the glow are faster (same pictures);
* there are 54 starts instead of 14, most of them from a guessed screen instead of a black one;
* a jump is no longer slowed by the preparations going on beside it, and these now go on while a part is playing, in the time left before its next picture.

| jump, ms in Firefox | before (load 1.3 to 1.8) | now |
|---|---|---|
| first on a fresh page, paused, to 70, 77, 103, 142 s (part 2) | 1976, 2157, 659, 1032 | 817, 790, 703, 825 |
| the same while playing | 1560, 1613, 644, 867 | 844, 839, 712, 791 |
| first on a fresh page, paused, to 18 places in part 2 | not measured | 348 to 984, the slowest at 135 s |
| first, to 320, 380, 440 s (parts 5, 6, 7) | 365, 399, 47 | 366, 389, 30 |
| later, paused, part 2 at 0.15, 0.4, 0.65, 0.95 | 2002, 1331, 1099, 2150 | 313, 432, 481, 1018 (*) |
| later, paused, parts 3 to 7, four places each | 29 to 396 | 30 to 394 |

One run each, load 1.6 to 1.7 for "now".  The 18 places were measured on the final code, the other rows of "now" before the last
starts were added.  (*) With those, the first jump to 138 s, 0.95 of the part, takes 428 ms.

`node tests/test_jumps.mjs` runs the page's worker in node: 240 random jumps, 166 more sent elsewhere on the way, four times with a fresh worker; every picture it sends
is that of the uninterrupted run.  All 29,352 pictures of parts 2 to 7 (pixels and palette) are the same before and after the change.

## Part lengths and pauses: what is exact, what is not

The loader (block 0, `0x10be`..`0x12d9`) never looks at the music and never restarts it: it reads the next part's program from
`DOPE.EXE`, relocates it, runs it, and goes on when it exits.  In one DOSBox-X run the music driver stopped at order 44; parts 5, 6
and 7 started all the same.  So what decides a start is the lengths and pauses before it.

| part | script, ticks | seconds | pause before it, s: DOSBox-X runs | page | starts on the page | music there |
|---|---|---|---|---|---|---|
| 1 | 2688 | 38.35 | 0.289 0.287 (0.907) | 0.288 | 0:00.29 | order 0 row 1 |
| 2 | 7296 | 104.10 | 0.13 0.17 0.16 | 0.15 | 0:39.00 | order 3 row 1 |
| 3 | 3605 | 51.44 | 0.12 0.14 0.20 | 0.15 | 2:23.25 | order 29 row 34 |
| 4 | 7430 | 106.01 | 0.25 0.39 | 0.32 | 3:15.00 | order 42 row 44 |
| 5 | 4544 | 64.83 | 0.13 | 0.13 | 5:01.14 | order 69 row 44 |
| 6 | 4027 | 57.46 | 0.47 | 0.47 | 6:06.44 | order 86 row 19 |
| 7 | 2450 | 34.96 | 0.43 | 0.43 | 7:04.33 | order 101 row 1 |

* **The lengths are exact** for a machine that makes a picture per tick (the first table).  On a slower one every script step runs over.
* **The pauses are a choice**: the mean of the DOSBox-X runs.  They are reading, unpacking and setting up, all speed of the machine; the code has no
  fixed wait there.  DOSBox-X reads the file from the host's memory, so a 1995 PC with a disk took longer, by an unknown amount.  The pauses before parts 5, 6 and 7 come from a single
  run and are good to about 0.1 s, and why parts 6 and 7 take three times as long is not known.  The third start of part 1 (0.907) was left out.
* **The start against the music, page and DOSBox-X** (`node tests/test_starts.mjs`, music rows read from the guest's memory).  Positive: later in DOSBox-X.
  Part 1: 0.00, +0.62, 0.00 s; part 2: 0.00, +0.65, +0.06; part 3: +1.81, +4.74, +7.59; part 4: +1.95, +8.49; part 5: +8.72; part 6: +8.87; part 7: +9.80 s.
  Parts 3 to 7 differ because the emulated machine did not keep up: part 2 ran 1.85, 4.10 and 7.48 s over its script,
  part 3 0.21 and 0.82, part 4 0.23, part 5 0.15, part 6 0.93 s.  No run started a part earlier than the page by more than 0.01 s.  There is no recording of a machine
  that keeps up all the way, so the starts of parts 3 to 7 are computed, not observed.
* **During a pause** the last picture stays, as in the original: a part sets the video mode only just before its first tick.  After part 2 that is a white
  screen, after part 6 a black one.  Before part 1 the original is still in text mode; the page shows black.
* **The music's speed**: the original's first three patterns are 0.5 % faster than libopenmpt's (the sound card's timer counts in 320 us steps).  The page
  starts each part on the original's row, so its pause before part 2 is 0.36 s instead of 0.15; within part 1 the music drifts up to 0.21 s behind the original's.
  Computed for 48 kHz.  libopenmpt rounds a tick to whole samples, so at 44.1 kHz the music would be 0.07 s ahead at the end; since 2026-12-27 the page
  always asks for 48 kHz.
* The page ends (7:39) with part 7, as the original does, which then goes back to text mode; the module would go on to 8:34.

## Music and picture

libopenmpt goes to the next row when it is sent to a time, so after a jump the music was ahead of the picture by up to a row, and the page took the asked time for the real one, so nothing corrected it. Now the picture's time comes from the audio clock without its steps (`web/js/playclock.js`), and the module starts at the picture's time to the sample (`seekExact` in `web/js/openmpt.js`).

| music minus picture, ms (Firefox, 48 kHz, 2026-12-27) | before | now |
|---|---|---|
| played from the start | -2.7 | -1.6 |
| after 9 jumps | -1.1 to +71.6 | -1.7 to +3.3 |
| after a pause | +54.5 | -1.6 |
| after 20 s of playing | +35.3 | -1.2 |

Measured with `node tests/test_music.mjs` (headless, muted): the samples the player really puts out are recorded in the page, found again in an uninterrupted rendering of the module, and compared with the picture's time at every refresh; one run each. It fails on the old player (`WEB=DIR` serves another copy). The pictures at the 9 jump times are the same as before (`--pictures`). Not checked: the delay of the sound card and the screen, 44.1 kHz, Chrome, the sound by ear.

The times are those of the song as libopenmpt plays it, so the known differences from the original listed above (its faster first patterns) are unchanged. New pictures per second in Firefox at 60 refreshes per second: 60.0 before, 59.8 now.

## Layout

```
web/index.html, writeup.html, style.css   the site: player, process, asm write-up
web/*.html            the docs as pages (engine, porting, port2 ... port7), made by tools/md2html.mjs
web/js/main.js        the page: audio callback, transport, part 1 / ports switch
web/js/openmpt.js     DOPE.MOD in libopenmpt (render, seek)
web/js/audioworklet.js  runs it on the audio thread and reports the song clock
web/js/playclock.js   the time of the picture, tied to the audio clock
web/vendor/           libopenmpt compiled to WebAssembly (chiptune3's build) and its licences
web/js/rnc.js         RNC ProPack decompressor -- reads the blocks out of DOPE.EXE
web/js/part1.js       part 1 transcoded: picture + scroll + palette, written as pixels
web/js/timeline.js    when each part starts, on the song's clock
web/js/emuparts.js    parts 2..7: the worker's pictures on the canvas
web/js/emuworker.js   the worker that runs a port at the page clock's pace, one 8 bit RGBA picture per tick (buffers recycled)
web/js/ports/         the ports: image.js (loader), index.js, engine3d.js, raster3.js, part2..7.js
web/data/             parts.json (relocation, lengths, pauses)
tools/vm/             the oracle: x86 interpreter, recompiler, VGA/DAC model, machine, partvm.js
tools/                extraction, DOSBox-X capture and snapshot, differential tests, renderers
tests/                regression tests (tests/data: the screens the lock step tests start parts 4..6 from)
docs/ANALYSIS.md      disassembly notes: EXE layout, driver, module, effects
docs/RUNTIME.md       how the parts were first made to run: video mode, code layout, load addresses
docs/PORTING.md       the porting method: oracle, lock step, polygon by polygon, lessons
docs/EFFECTS.md       what each part shows, how, and the seven 3D models (tools/models.mjs, tools/shots.mjs)
docs/ENGINE.md        the 3D engine parts 2, 3, 5, 6, 7 share, and how its five copies differ
docs/PORT2..7.md      what each part turned out to be
```

## Verify

```
python3 tests/test_tools.py      # EXE header, 8 RNC blocks + CRCs, MOD layout
node tests/test_rnc.mjs          # the JS decompressor against the same CRCs
node tests/test_part1.mjs        # part 1: picture, scroll units, palette, frames
node tests/test_openmpt.mjs      # DOPE.MOD in libopenmpt: channels, seek, rates
node tests/test_port4.mjs [--quick]   # part 4's port, every routine against the original (8 moments)
node tests/test_port4_run.mjs    # part 4's port in lock step with the original, whole part (4 min)
node tests/test_engine3.mjs [--quick]  # the 3D engine's routines against block 3
node tests/test_port3_run.mjs [--block 2|3|5|6|7] [--poly]   # a 3D part's port in lock step, whole part (--poly: polygon by polygon)
node tests/test_rate.mjs original [block...]   # one picture per tick, the page's code path against the original (block 2: 20 min)
node tests/test_rate.mjs jumps [block...]      # jumps, skipped and repeated pictures = playing; ms per picture
node tests/test_jumps.mjs [jumps] [seed]      # random jumps through the page's worker, some redirected = playing
node tests/test_starts.mjs [44100]             # the parts' starts against the music, page and DOSBox-X, differences in seconds
node tests/test_firefox.mjs [--url URL]        # the real page in muted headless Firefox: pictures/s, pause, jumps byte for byte
node tests/test_music.mjs [URL]                # music against picture: the samples really played, in muted headless Firefox
node tests/test_browser.mjs      # the real page in headless Chrome: audio, pause, seek, loop
node tests/test_page_ports.mjs   # the real page shows the ports' pictures (parts 3, 5, 7 byte for byte)
node tools/perf.mjs [seconds]    # where the page stutters: frame intervals, worker times, heap, per part

# the oracle itself
node tests/test_partvm.mjs       # parts 2..7 from DOPE.EXE in the interpreter: ISR, picture, pinned digests
node tests/test_x86.mjs          # interpreter regressions found by the Unicorn replay
node tests/test_jit.mjs [runs]   # recompiler == interpreter, lock step, all six parts
node tests/test_vga.mjs          # the VGA model
node tools/difftrace2.mjs 6 --n 600000 --out build/diff6
.venv/bin/python tools/diffcheck2.py build/diff6   # .venv has unicorn + capstone

# ground truth from the original (needs DOSBox-X and Xvfb)
python3 tools/refcapture.py --start 18 --seconds 8 --interval 2 --out build/ref
python3 tools/blocksnap.py --seconds 470 --out build/snap      # every part at its start
python3 -I tools/startrows.py    # the music's row at each start, from those snapshots (tests/data/dosbox_starts.json)
```

## Part 1: transcoded

The first 38 s are **part 1 as the original left it**.  It is not emulated or
reconstructed, it is **transcoded**:

* `web/js/rnc.js` decompresses the demo's own block 1 out of `DOPE.EXE` (the
eight blocks verify against the CRCs stored in the file), and `web/js/part1.js`
  takes part 1's picture strip and its two palette index tables from it;
* there is **no emulator in the page**.  The part's 0xc3 row picture is a window
  copy at a start that comes straight from the counter (`4 * (counter >> 4) +
  ((counter >> 2) & 3) - 1` pixels), and the DAC is rebuilt from two ramps the
  original fills from the same counter — 64 colours, `clamp(rampA[tblA[i]] +
  rampB[tblB[i]], 63)`;
* **the frames are the original's pixels**: 11 of the 15 captured reference
  frames are byte identical, and the other four differ by 8 pixels each (32 of
  960,000, all in the last picture row); `node tools/part1check.mjs` renders
  them from `DOPE.EXE` alone, with no snapshot.  In the page, a canvas grab at
  `?t=5` is byte identical to the node render of counter 690;
* the earlier "the picture content differs" and "not pixel exact" conclusions
  were a **units error in this port**: the card's picture memory is four planes
  read back with four pixels per plane byte, and the CRTC start/offset
  registers count plane bytes.  With those units right the reference frames are
  an exact window into the unpacked picture,
  `screen(x,y) = picture[1024*y + x + 4*start + pan - 321]`;
* the interpreter that was used to *find* all of this (`tools/vm/`, driven by
  `tools/vmrun.mjs`) runs the frozen snapshot and agrees with the transcode
  frame for frame, which is how the transcode was checked.

Measured facts the port is built on (details in `docs/RUNTIME.md`):

* the demo sets **mode 13h** through `int 10h` and then reprograms it: the
  CRTC gets `0x13 = 0xa8` (168 words = 336 plane bytes, i.e. 1344 pixel lines),
  the sequencer is put in planar mode (memory mode 6) and the map mask is
  rewritten per plane during the unpack, and the attribute controller has its
  split-screen bit cleared — so it is not a plain linear framebuffer;
* part 1 lives at loader + `0x7540` (`0xf7b0` with a bare DOS load); block
  offset `0xcd5` is segment offset `0xbd5` once the loader has mapped the
  block (measured entry `0xf8b:0xbd5`, linear `0x10485`);
* a part is **not self contained** — it unpacks from `ds = 0x00e4`,
  `si = 0x70a` (linear `0x154a`), so the port has to reproduce the loader's
  memory placement too;
* the part's own `int 8` handler increments `cs:0x1e`, advances the shared
  counter `cs:0x16a` by 2, reloads the PIT from a divisor it calibrates against
  the retrace, reprograms the CRTC start and rewrites 0xc0 DAC entries.  It waits
  for the retrace before it arms the timer again, so it runs once per retrace,
  70.086 times a second, and part 1's 5376 counts last 38.35 s.  (An earlier "69,
  measured" was an artefact of the capture tool: `docs/RUNTIME.md`, Timing);
* the scroll routine `0xc8b` writes `counter >> 4` to the CRTC start and
  `0xca3` writes `((counter >> 2) & 3) * 2` to the panning register; `0xc24`
  rebuilds the 0xc0 DAC entries from two 64 entry ramps that `0xc00` fills from
  `counter - 0x1f4`, so the picture is one full width of scroll (1024 pixels
  plus the 320 pixel gap) and a crossfade between two palettes.

Ground truth is now available and reproducible: `tools/refcapture.py` boots
the real `DOPE.EXE` in DOSBox-X with Gravis Ultrasound emulation and writes
native 320x200 palette PNGs, and `tools/probe.py` locates the unpacked blocks
in the emulated RAM while the demo runs.  Any replacement has to match those
frames, and that is now measurable.

Original: (c) 1995 Complex — jmagic / jugi / reward.  Music replay routine
based on Oskari Tammelin's ProTracker for GUS, as credited in `DOPE.TXT`.
