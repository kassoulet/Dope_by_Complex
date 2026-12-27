/*
 * dope/timeline.js -- when each part starts, in seconds of the song as libopenmpt plays it.
 *
 * Nothing in DOPE.EXE waits for the music.  The loader starts the module, then runs the seven parts one
 * after the other (block 0, 0x10be..0x12d9): read the part's program from DOPE.EXE, relocate it, jump to
 * it, and when it exits go on with the next.  A part lasts what its script says, in 70.086 Hz interrupts;
 * reading and unpacking the next one costs a pause, which depends on the machine.  web/data/parts.json
 * has the lengths (`ticks`, from the scripts) and the pauses (`pause`, in seconds before the part,
 * measured in DOSBox-X: docs/RUNTIME.md).  During a pause the last picture stays on the screen.
 *
 * The first three patterns are a little faster in the original than in libopenmpt: the sound card's timer
 * counts in steps of 320 us, so the driver's tick is 70 steps (22.4 ms) where 111 BPM asks for 22.52.
 * libopenmpt rounds a tick down to whole samples: at 48 kHz 1081 samples (22.521 ms), and 983 (20.479 ms)
 * from the fourth pattern on, where the driver has 64 steps (20.48 ms).  songTime() turns the original's
 * clock into the time at which libopenmpt plays the same row, so that a part starts on the row it starts
 * on in the original.  At 44.1 kHz the rounding is another one (0.07 s at the end), so main.js asks for 48 kHz.
 */
import { TICK_HZ } from "./ports/image.js";

const SLOW_TICKS = 192 * 9; // orders 0 to 2: 192 rows of 9 ticks at 111 BPM; then 3 ticks a row at 122 BPM
const STEP = 320e-6;
const SLOW = 70 * STEP, FAST = 64 * STEP; // the driver's ticks
const SLOW_PAGE = 1081 / 48000, FAST_PAGE = 983 / 48000; // libopenmpt's

/** Seconds of the original's music -> seconds of libopenmpt's, at the same place in the module. */
export function songTime(s) {
  const slowEnd = SLOW_TICKS * SLOW;
  return s < slowEnd ? s * SLOW_PAGE / SLOW : SLOW_TICKS * SLOW_PAGE + (s - slowEnd) * FAST_PAGE / FAST;
}

/**
 * @param table  web/data/parts.json
 * @returns part1: [start, end], starts and ends of parts 2 to 7, end of the demo: seconds of libopenmpt's
 *          song; original: the starts of parts 1 to 7 in seconds of the original's music
 */
export function timeline(table) {
  let t = table.part1Pause; // the clock of the original: the music has started, part 1 is being loaded
  const original = [t], starts = [], ends = [];
  const part1 = [songTime(t), songTime(t) + table.part1Ticks / TICK_HZ];
  t += table.part1Ticks / TICK_HZ;
  for (const p of table.parts) {
    t += p.pause;
    original.push(t);
    starts.push(songTime(t));
    ends.push(songTime(t) + p.ticks / TICK_HZ);
    t += p.ticks / TICK_HZ;
  }
  return { part1, starts, ends, end: ends.at(-1), original };
}
