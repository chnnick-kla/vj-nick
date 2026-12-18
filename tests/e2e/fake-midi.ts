/**
 * Init script: a fake Web MIDI controller. In the page, window.__midi.send([status, data1, data2]) plays it
 * (optionally with the message's timestamp, ms on the performance clock; default now).
 */
export function fakeMidi() {
  const listeners: { onmidimessage: ((e: unknown) => void) | null; name: string; state: string; type: string } = {
    onmidimessage: null, name: 'Fake Pads', state: 'connected', type: 'input',
  };
  const access = { inputs: new Map([['1', listeners]]), outputs: new Map(), onstatechange: null as null | ((e: unknown) => void) };
  (navigator as any).requestMIDIAccess = async () => access;
  (window as any).__midi = {
    send: (bytes: number[], timeStamp = performance.now()) => listeners.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp }),
    unplug: () => {
      listeners.state = 'disconnected';
      access.onstatechange?.({ port: listeners });
    },
  };
}
