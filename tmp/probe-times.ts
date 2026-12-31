import { snapshotOf, fixtures } from '../test/support.ts';

for (const f of ['ship.capture', 'foot.capture']) {
  for (const at of [0, 5, 99]) {
    const s = snapshotOf(`${fixtures}/${f}`, at, 123_456_789_000);
    console.log(`${f} frame ${at}: gameTime=${s.gameTimeUnixMs} universe=${s.universeTimeMs} received=${s.receivedAt} actor=${s.actorPresent}`);
  }
}
