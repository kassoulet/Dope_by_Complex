// node tests/test_music.mjs [URL] [--short] [--pictures] : music against picture in headless Firefox (musiclib.mjs says how).
//   URL: a live page instead of web/; WEB=DIR: serve another copy of this folder (e.g. an older version)
//   --short: start, jumps and pause only; --pictures: only print a fingerprint of the paused picture at each jump time
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Song } from '../web/js/openmpt.js';
import { musicTest } from './musiclib.mjs';
const web = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const song = await Song.load(new Uint8Array(readFileSync(web + '/DOPE.MOD')));
const render = (_file, rate, secs) => {
  const l = new Float32Array(secs * rate), r = new Float32Array(secs * rate);
  song.seek(0); song.render(l, r, l.length, rate);
  return l.map((v, i) => v + r[i]);
};
await musicTest({
  web, root: process.env.WEB, page: 'web/', canvas: '#screen', ready: '!!window.__dope', render,
  modules: [{ file: 'DOPE.MOD', from: 0, secs: 460 }],
  play: '__dope.play()', pause: '__dope.pause()', playing: '!__dope.paused', jump: t => `__dope.seek(${t})`, time: '__dope.t',
  beforePictures: '__dope.play(), setTimeout(() => __dope.pause(), 2000)', settled: "!/seeking/.test(__dope.status)",
  jumps: [15.33, 47.7, 80.05, 121.3, 170.6, 240.2, 300.3, 390.9, 430.4], long: 180,
});
