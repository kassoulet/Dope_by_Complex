/*
 * dope/ports/index.js -- the parts that run as ports (JavaScript rewritten from
 * the machine code) instead of in the emulator.  A port has the same job as a
 * PartRunner for the page's worker -- be at tick N, have a picture -- but is
 * driven differently: it has no instructions to run, only ticks to advance.
 */
import { loadImage } from './image.js';
import { Part2 } from './part2.js';
import { Part3 } from './part3.js';
import { Part4 } from './part4.js';
import { Part5 } from './part5.js';
import { Part6 } from './part6.js';
import { Part7 } from './part7.js';

const PORTS = {
  2: Part2,
  3: Part3,
  4: Part4,
  5: Part5,
  6: Part6,
  7: Part7,
};

export const hasPort = (block) => block in PORTS;

export class PortRunner {
  constructor(block, spec, screen, saved = null) {
    const image = loadImage(block, spec.reloc);
    this.port = new PORTS[spec.block](image, { screen: screen && screen.pixels, pal: screen && screen.pal, ticks: spec.ticks, saved });
    this.spec = spec;
    this.exited = false;
  }

  get tick() { return this.port.total ?? this.port.ticks; }

  /** Move the part to timer tick `tick`, or as far as it gets before `deadline` (performance.now()). */
  advanceTo(tick, deadline) {
    this.port.advanceTo(tick, deadline);
    if (this.port.done) this.exited = true;
  }

  /** Is the picture that of the current tick?  (Not while a jump is still being worked through.) */
  get fresh() { return this.port.fresh; }

  /** The picture and palette as the card shows them now, without copying: valid until the next advanceTo. */
  view() { return { pixels: this.port.vram, pal: this.port.dac }; }

  /** The picture and palette as the card shows them now (copies). */
  snapshot() {
    return { pixels: this.port.vram.slice(), pal: this.port.dac.slice() };
  }
}
