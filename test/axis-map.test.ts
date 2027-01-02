// The browser-shared role table, loaded in Node's vm with a fake window so the split-stick words,
// button labels and query serialisation are pinned without a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { projectRoot } from './support.ts';

interface AxisMap {
  roles: { role: string; name: string; kind: string; axis: number; zero: string; orient: string }[];
  stickPairs: { name: string; horizontal: string; vertical: string }[];
  parseNamed: (text: string) => Record<string, Record<string, unknown>>;
  mappingFor: (axes: string, named: string, invert: string, pads?: unknown[], mode?: string) => Record<string, Record<string, unknown>>;
  padMode: (text: string) => string;
  detectLayout: (pads: unknown[], mode?: string) => {
    mode: string; requested: string; flightDevices: number[]; gamepadDevice: number | null;
    throttleDevice: number | null; stickDevice: number | null;
  };
  describeLayout: (layout: unknown) => string;
  roleFieldText: (entry: Record<string, unknown>) => string;
  mapQueryText: (map: Record<string, Record<string, unknown>>) => string;
  parseButtonItems: (text: string) => { label: string; index?: number; device?: number; truncated: boolean; grip: string }[];
  sticksFor: (map: Record<string, Record<string, unknown>>, pads: { axes: number[]; buttons?: unknown[]; id?: string }[], named: unknown[], mode?: string) => {
    split: boolean;
    device: number;
    role: string | null;
    horizontal: { device: number; axis: number; axisRole: string | null; orient: string; split: boolean; names: string[] };
    vertical: { device: number; axis: number; axisRole: string | null; orient: string; split: boolean; names: string[] };
  }[];
}

function loadAxisMap(): AxisMap {
  const source = readFileSync(`${projectRoot}/public/shared/axis-map.js`, 'utf8');
  const sandbox: { window: { TelemetryOverlayAxisMap?: AxisMap } } = { window: {} };
  vm.runInNewContext(source, sandbox);
  assert.ok(sandbox.window.TelemetryOverlayAxisMap !== undefined);
  return sandbox.window.TelemetryOverlayAxisMap;
}

test('split, orientation, reverse and end words round-trip through the ?map= query', () => {
  const api = loadAxisMap();
  const map = api.mappingFor('', 'LS-X=+split+h,LS-Y=+split+v+rev+end', '');
  assert.strictEqual(map['LS-X'].split, true);
  assert.strictEqual(map['LS-X'].orient, 'h');
  assert.strictEqual(map['LS-Y'].split, true);
  assert.strictEqual(map['LS-Y'].orient, 'v');
  assert.strictEqual(map['LS-Y'].invert, true);
  assert.strictEqual(map['LS-Y'].zero, 'end');
  assert.strictEqual(api.roleFieldText(map['LS-X']), '+split+h');
  assert.strictEqual(api.roleFieldText(map['LS-Y']), '+split+v+rev+end');
  assert.strictEqual(api.mapQueryText(map), 'LS-X=+split+h,LS-Y=+split+v+rev+end');
  // Combined is the default: no split word means no split and the role's natural orientation.
  assert.strictEqual(map['RS-X'].split, false);
  assert.strictEqual(map['RS-X'].orient, 'h');
  assert.strictEqual(map['RS-Y'].orient, 'v');
  assert.strictEqual(api.roleFieldText(map['RS-X']), '');
});

test('sticksFor carries the split flags and axis roles for both stick pairs', () => {
  const api = loadAxisMap();
  const pads = [{ axes: [0, 0, 0, 0, 0, 0, 0, 0] }, { axes: [0, 0, 0, 0, 0, 0, 0, 0] }];
  const map = api.mappingFor('', 'LS-X=+split+h,LS-Y=+split+v,RS-X=2/0,RS-Y=2/1', '');
  const pairs = api.sticksFor(map, pads, []);
  assert.ok(pairs.length >= 2);
  assert.strictEqual(pairs[0].split, true);
  assert.strictEqual(pairs[0].horizontal.axisRole, 'LS-X');
  assert.strictEqual(pairs[0].horizontal.orient, 'h');
  assert.strictEqual(pairs[0].vertical.axisRole, 'LS-Y');
  assert.strictEqual(pairs[0].vertical.orient, 'v');
  assert.strictEqual(pairs[1].device, 1);
  assert.strictEqual(pairs[1].split, false);
  assert.strictEqual(pairs[1].horizontal.axisRole, 'RS-X');
});

test('a free-typed button label up to 24 letters survives parsing and long ones truncate', () => {
  const api = loadAxisMap();
  const items = api.parseButtonItems('b8=target next friendly');
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].label, 'target next friendly');
  assert.strictEqual(items[0].index, 8);
  assert.strictEqual(items[0].truncated, false);
  const long = api.parseButtonItems('2/b4=this label is far longer than twenty four letters');
  assert.strictEqual(long[0].device, 1);
  assert.strictEqual(long[0].label.length, 24);
  assert.strictEqual(long[0].truncated, true);
});

function flightPad(id: string, axes: number, buttons = 24) {
  return { id, axes: new Array(axes).fill(0), buttons: new Array(buttons).fill(false) };
}

test('a two-device HOTAS maps its stick to the second physical device, one panel pair per device', () => {
  const api = loadAxisMap();
  const pads = [
    flightPad('Generic Throttle Quadrant', 4, 18),
    flightPad('Generic Flight Stick', 5, 24),
  ];
  const layout = api.detectLayout(pads, 'auto');
  assert.strictEqual(layout.mode, 'hotas');
  assert.strictEqual(layout.throttleDevice, 0);
  assert.strictEqual(layout.stickDevice, 1);
  assert.match(api.describeLayout(layout), /throttle on device 1.*stick on device 2/);
  const map = api.mappingFor('', '', '', pads, 'auto');
  assert.strictEqual(map.throttle.device, 0);
  assert.strictEqual(map.throttle.axis, 0);
  assert.strictEqual(map.throttle.zero, 'end');
  // The second physical device is the stick, not a second stick on device 1.
  assert.strictEqual(map['RS-X'].device, 1);
  assert.strictEqual(map['RS-X'].axis, 0);
  assert.strictEqual(map['RS-Y'].device, 1);
  assert.strictEqual(map['RS-Y'].axis, 1);
  assert.strictEqual(map.rotZ.device, 1);
  assert.strictEqual(map.rotZ.axis, 2);
  const pairs = api.sticksFor(map, pads, [], 'auto');
  assert.strictEqual(pairs.length, 2);
  assert.strictEqual(pairs[0].device, 0);
  assert.strictEqual(pairs[0].horizontal.device, 0);
  assert.strictEqual(pairs[0].horizontal.axis, 0);
  assert.strictEqual(pairs[0].vertical.axis, 1);
  assert.ok(pairs[0].horizontal.names.includes('Throttle'));
  assert.strictEqual(pairs[1].device, 1, 'stick inputs 2 answers the second physical device');
  assert.strictEqual(pairs[1].horizontal.device, 1);
  assert.strictEqual(pairs[1].horizontal.axis, 0);
  assert.strictEqual(pairs[1].vertical.axis, 1);
  assert.ok(pairs[1].horizontal.names.includes('Right stick X'));
});

test('the HOTAS detector reads generic device words, not one brand, and falls back to device order', () => {
  const api = loadAxisMap();
  const vkb = [
    flightPad('VKB-Sim STECS Throttle System', 4, 28),
    flightPad('VKB-Sim Gladiator NXT EVO', 3, 24),
  ];
  const vkbLayout = api.detectLayout(vkb, 'auto');
  assert.strictEqual(vkbLayout.mode, 'hotas');
  assert.strictEqual(vkbLayout.throttleDevice, 0);
  assert.strictEqual(vkbLayout.stickDevice, 1);
  // Reverse enumeration still identifies the named stick and throttle devices.
  const reversed = api.detectLayout([vkb[1], vkb[0]], 'auto');
  assert.strictEqual(reversed.mode, 'hotas');
  assert.strictEqual(reversed.throttleDevice, 1);
  assert.strictEqual(reversed.stickDevice, 0);
  // Two unnamed flight devices use the HOTAS convention: first throttle, second stick.
  const unnamed = [flightPad('Device 7', 6, 20), flightPad('Device 8', 5, 18)];
  const fallback = api.detectLayout(unnamed, 'auto');
  assert.strictEqual(fallback.mode, 'hotas');
  assert.strictEqual(fallback.throttleDevice, 0);
  assert.strictEqual(fallback.stickDevice, 1);
  const fallbackMap = api.mappingFor('', '', '', unnamed, 'auto');
  const fallbackPairs = api.sticksFor(fallbackMap, unnamed, [], 'auto');
  assert.deepStrictEqual(Array.from(fallbackPairs, (pair) => pair.device), [0, 1]);
});

test('a gamepad keeps its own left/right layout as an explicit option beside a HOTAS', () => {
  const api = loadAxisMap();
  const pads = [
    flightPad('Generic HOTAS Throttle', 4, 18),
    flightPad('Generic Flight Stick', 5, 24),
    flightPad('Xbox Wireless Controller', 4, 17),
  ];
  const auto = api.detectLayout(pads, 'auto');
  assert.strictEqual(auto.mode, 'hotas');
  assert.deepStrictEqual(Array.from(auto.flightDevices), [0, 1]);
  assert.strictEqual(auto.gamepadDevice, 2);
  const autoMap = api.mappingFor('', '', '', pads, 'auto');
  assert.strictEqual(api.sticksFor(autoMap, pads, [], 'auto')[1].device, 1);
  // Choosing the gamepad layout gives the controller's left/right pairs instead.
  const padLayout = api.detectLayout(pads, 'gamepad');
  assert.strictEqual(padLayout.mode, 'gamepad');
  assert.strictEqual(padLayout.gamepadDevice, 2);
  const padMap = api.mappingFor('', '', '', pads, 'gamepad');
  assert.strictEqual(padMap['LS-X'].device, 2);
  assert.strictEqual(padMap['RS-X'].device, 2);
  const padPairs = api.sticksFor(padMap, pads, [], 'gamepad');
  assert.strictEqual(padPairs[0].device, 2);
  assert.strictEqual(padPairs[0].horizontal.axis, 0);
  assert.strictEqual(padPairs[1].device, 2);
  assert.strictEqual(padPairs[1].horizontal.axis, 2);
  // A single gamepad keeps the standard layout with no option needed.
  const single = [flightPad('Xbox Wireless Controller', 4, 17)];
  const singleMap = api.mappingFor('', '', '', single, 'auto');
  assert.strictEqual(singleMap['LS-X'].device, 0);
  assert.strictEqual(singleMap['RS-X'].device, 0);
  assert.strictEqual(singleMap['RS-X'].axis, 2);
  const singlePairs = api.sticksFor(singleMap, single, [], 'auto');
  assert.strictEqual(singlePairs.length, 2);
  assert.strictEqual(singlePairs[0].horizontal.axis, 0);
  assert.strictEqual(singlePairs[1].horizontal.axis, 2);
});
