import { describe, expect, it } from 'vitest';
import { deriveKeys, mqttPacket, parsePackets, RelayLink, seal, unseal, type Frame } from './relay';
import { parseCodeInput } from './room';

describe('room code input', () => {
  it.each([
    ['ABC234', 'ABC234'],
    [' abc234 \n', 'ABC234'],
    ['abc-234', 'ABC234'],
    ['https://chaos-chess.vercel.app/?join=ABC234', 'ABC234'],
    ['Play me! https://x.app/?a=1&join=abc234 now', 'ABC234'],
    ['Room code: ABC234', 'ABC234'],
    ['ABC234X', 'ABC234'],
    ['AB', 'AB'],
  ])('reads %j', (input, code) => expect(parseCodeInput(input)).toBe(code));
});

describe('relay', () => {
  it('splits and joins MQTT packets', () => {
    const big = new Uint8Array(20000).fill(7);
    const a = mqttPacket(0x30, big);
    const b = mqttPacket(0xd0);
    const all = new Uint8Array([...a, ...b]);
    const first = parsePackets(all.slice(0, 500));
    expect(first.packets).toHaveLength(0);
    const { packets, rest } = parsePackets(new Uint8Array([...first.rest, ...all.slice(500)]));
    expect(packets.map((p) => [p.head, p.body.length])).toEqual([[0x30, 20000], [0xd0, 0]]);
    expect(rest).toHaveLength(0);
  });

  it('only opens messages with the right room code', async () => {
    const a = await deriveKeys('ABC234');
    const b = await deriveKeys('ABC235');
    const sealed = await seal(a.key, { hi: 1 });
    expect(await unseal(a.key, sealed)).toEqual({ hi: 1 });
    await expect(unseal(b.key, sealed)).rejects.toThrow();
    expect(a.topic).not.toBe(b.topic);
  });

  it('delivers in order, once, despite loss, duplicates and reordering', () => {
    const wire: Frame[] = [];
    const acks: Frame[] = [];
    const got: unknown[] = [];
    const a = new RelayLink('b', 'a', (f) => wire.push(f));
    const b = new RelayLink('a', 'b', (f) => acks.push(f));
    b.onData = (d) => got.push(d);
    [1, 2, 3].forEach((n) => a.send(n));
    b.receive(wire[2]);
    b.receive(wire[0]);
    b.receive(wire[0]); // message 2 was lost
    expect(got).toEqual([1]);
    acks.splice(0).forEach((f) => a.receive(f));
    wire.length = 0;
    a.tick(Date.now() + 4000);
    wire.forEach((f) => b.receive(f));
    expect(got).toEqual([1, 2, 3]);
    acks.forEach((f) => a.receive(f));
    wire.length = 0;
    a.tick(Date.now() + 8000);
    expect(wire.filter((f) => f.k === 'dat')).toHaveLength(0);
  });
});
