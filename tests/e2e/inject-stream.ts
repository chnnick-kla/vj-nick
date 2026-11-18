/**
 * Init script: replaces getUserMedia with a MediaStream that plays a fixture WAV on loop,
 * starting `offset` seconds in. Fallback for machines where Chrome's
 * --use-file-for-fake-audio-capture hangs (seen on macOS). Runs in the page: self-contained.
 */
export function injectFakeMic({ url, offset }: { url: string; offset: number }) {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const buf = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest);
    src.start(0, offset);
    (window as unknown as { __injectStart: number }).__injectStart = performance.now();
    return dest.stream;
  };
}
