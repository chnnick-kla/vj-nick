// Custom visuals, Shadertoy format (PLAN.md Phase 5): wrapping, pre-checks, error line mapping, sound texture.
import { describe, expect, it } from 'vitest';
import { MUSIC_UNIFORMS, SOUND_TEXTURE_WIDTH, fillSoundTexture, parseShaderLog, precheck, wrapShadertoy } from '../../src/visuals/custom/shadertoy.ts';

const OK = `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  fragColor = vec4(uv, uBeatPulse, 1.0);
}`;

describe('wrapShadertoy', () => {
  it('declares the Shadertoy inputs and every music uniform, and calls mainImage', () => {
    const { fragment, full } = wrapShadertoy(OK);
    for (const name of ['iResolution', 'iTime', 'iTimeDelta', 'iFrame', 'iMouse', 'iDate', 'iChannel0', 'iChannel3', 'iSampleRate'])
      expect(fragment).toMatch(new RegExp(`uniform \\w+ ${name}\\b`));
    for (const [name, type] of MUSIC_UNIFORMS) expect(fragment).toContain(`uniform ${type} ${name};`);
    expect(fragment).toContain('mainImage(c, gl_FragCoord.xy)');
    expect(fragment).not.toContain('#version');
    expect(full.startsWith('#version 300 es\n')).toBe(true);
  });

  it('resets line numbers to the user source (#line 1 right before it)', () => {
    const { fragment } = wrapShadertoy(OK);
    expect(fragment).toContain(`#line 1\n${OK}\n`);
  });

  it('converts the display-referred output to linear (the render target is linear)', () => {
    expect(wrapShadertoy(OK).fragment).toMatch(/dropSrgbToLinear\(clamp\(c\.rgb/);
  });
});

describe('precheck', () => {
  it('accepts a normal Shadertoy Image shader', () => expect(precheck(OK)).toEqual([]));
  it('needs mainImage (not inside a comment)', () => {
    expect(precheck('// void mainImage(out vec4 c, in vec2 p) {}\nvoid foo() {}')[0].message).toMatch(/No mainImage/);
  });
  it('flags main() and #version with their lines', () => {
    const p = precheck(`${OK}\n\nvoid main() {}`);
    expect(p).toHaveLength(1);
    expect(p[0].line).toBe(6);
    const v = precheck(`  \n#version 300 es\n${OK}`);
    expect(v[0].line).toBe(2);
  });
});

describe('parseShaderLog', () => {
  it('maps driver errors to the user line and drops the summary line', () => {
    const log = "ERROR: 0:3: 'fragColr' : undeclared identifier\nERROR: 0:3: 'assign' : cannot convert\nERROR: 2 compilation errors.  No code generated.\n";
    expect(parseShaderLog(log, OK)).toEqual([
      { line: 3, message: "'fragColr' : undeclared identifier" },
      { line: 3, message: "'assign' : cannot convert" },
    ]);
  });
  it('lines past the user source are reported as wrapper problems (line 0)', () => {
    const p = parseShaderLog("ERROR: 0:40: 'mainImage' : no matching overloaded function found", OK);
    expect(p[0].line).toBe(0);
    expect(p[0].message).toMatch(/wrapper/);
  });
  it('keeps unrecognised log lines as messages', () => {
    expect(parseShaderLog('something odd', OK)).toEqual([{ line: 0, message: 'something odd' }]);
  });
});

describe('fillSoundTexture', () => {
  it('row 0 = the first 512 FFT bins, row 1 = 512 waveform samples (Shadertoy layout)', () => {
    const freq = Uint8Array.from({ length: 1024 }, (_, i) => i % 256);
    const wave = Uint8Array.from({ length: 2048 }, (_, i) => (i * 7) % 256);
    const out = new Uint8Array(SOUND_TEXTURE_WIDTH * 2);
    fillSoundTexture(freq, wave, out);
    expect([...out.subarray(0, 512)]).toEqual([...freq.subarray(0, 512)]);
    expect([...out.subarray(512)]).toEqual([...wave.subarray(0, 512)]);
  });
  it('pads short input with silence (0 FFT, 128 waveform)', () => {
    const out = new Uint8Array(1024);
    fillSoundTexture(new Uint8Array(10).fill(9), new Uint8Array(0), out);
    expect(out[9]).toBe(9);
    expect(out[10]).toBe(0);
    expect(out[600]).toBe(128);
  });
});
