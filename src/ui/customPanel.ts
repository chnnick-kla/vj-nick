import { compileCheck, createCustomScene, type CustomSceneDeps, type CustomShaderDef } from '../visuals/custom/customScene.ts';
import { loadLibrary, saveLibrary } from '../visuals/custom/library.ts';
import { MUSIC_UNIFORMS, parseShaderLog, precheck, wrapShadertoy, type ShaderProblem } from '../visuals/custom/shadertoy.ts';
import type { Renderer } from '../visuals/renderer.ts';

const SHADER_FILE = /\.(glsl|frag|txt)$/i;

/**
 * "Custom..." panel: paste a Shadertoy Image shader or drop a .glsl/.frag file, compile it (errors point at
 * the user's lines), and it becomes a scene. Saved shaders come back on reload.
 */
export class CustomPanel {
  private readonly el = document.querySelector<HTMLElement>('#custom')!;
  private readonly name = this.q<HTMLInputElement>('#custom-name');
  private readonly credit = this.q<HTMLInputElement>('#custom-credit');
  private readonly src = this.q<HTMLTextAreaElement>('#custom-src');
  private readonly errors = this.q<HTMLElement>('#custom-errors');
  private readonly list = this.q<HTMLElement>('#custom-list');
  private readonly addBtn = this.q<HTMLButtonElement>('#custom-add');
  private readonly file = this.q<HTMLInputElement>('#custom-file');
  private library: CustomShaderDef[] = loadLibrary();
  /** Library entry being edited (Save replaces it), or null for a new one. */
  private editing: string | null = null;
  /** Called after the scene list changes (number keys, auto button). */
  onChange: () => void = () => {};

  constructor(private readonly renderer: Renderer, private readonly deps: CustomSceneDeps) {
    this.q('#custom-uniforms').textContent = [
      'Shadertoy: iTime iTimeDelta iFrame iFrameRate iResolution iMouse iDate iSampleRate',
      '           iChannel0 = sound (512x2: row 0 FFT, row 1 waveform, like Shadertoy); iChannel1-3 black',
      '',
      ...MUSIC_UNIFORMS.map(([n, t, doc]) => `${t.padEnd(5)} ${n.padEnd(16)} ${doc}`),
    ].join('\n');
    this.q('#custom-close').onclick = () => this.toggle(false);
    this.q('#custom-new').onclick = () => this.edit(null);
    this.q('#custom-open').onclick = () => this.file.click();
    this.file.onchange = () => {
      const f = this.file.files?.[0];
      if (f) void this.loadFile(f);
      this.file.value = '';
    };
    this.addBtn.onclick = () => this.submit();
    this.src.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') this.submit();
      if (e.key === 'Tab') {
        e.preventDefault();
        this.src.setRangeText('  ', this.src.selectionStart, this.src.selectionEnd, 'end');
      }
    });
    // Drop a shader file anywhere on the page.
    window.addEventListener('dragover', (e) => {
      if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      const f = [...(e.dataTransfer?.files ?? [])].find((x) => SHADER_FILE.test(x.name));
      if (!f) return;
      e.preventDefault();
      void this.loadFile(f);
    });
    for (const def of this.library) this.install(def);
    this.renderList();
  }

  get open() {
    return !this.el.hidden;
  }

  toggle(open = this.el.hidden) {
    this.el.hidden = !open;
    if (open) this.src.focus();
  }

  private async loadFile(f: File) {
    this.edit(null);
    this.src.value = await f.text();
    this.name.value = f.name.replace(SHADER_FILE, '');
    this.toggle(true);
    this.submit();
  }

  private edit(id: string | null) {
    this.editing = id;
    const def = this.library.find((d) => d.id === id);
    this.name.value = def?.name ?? '';
    this.credit.value = def?.credit ?? '';
    this.src.value = def?.source ?? '';
    this.addBtn.textContent = def ? 'Save changes' : 'Add scene';
    this.showProblems([]);
    this.renderList();
  }

  /** Compile; on success add (or replace) the scene and switch to it. */
  private submit() {
    const source = this.src.value;
    let problems: ShaderProblem[] = precheck(source);
    if (!problems.length) {
      const log = compileCheck(this.renderer.context, wrapShadertoy(source).full);
      if (log) problems = parseShaderLog(log, source);
    }
    this.showProblems(problems);
    if (problems.length) return;

    const old = this.library.find((d) => d.id === this.editing);
    const def: CustomShaderDef = {
      id: old?.id ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: this.uniqueName(this.name.value.trim() || 'custom', old?.id),
      source,
      credit: this.credit.value.trim() || undefined,
      added: old?.added ?? Date.now(),
    };
    if (old) {
      this.library[this.library.indexOf(old)] = def;
      this.renderer.replaceScene(this.sceneIndex(old.name), this.entry(def));
    } else {
      this.library.push(def);
      this.install(def);
    }
    this.renderer.setScene(this.sceneIndex(def.name));
    const saved = saveLibrary(this.library);
    this.edit(def.id);
    this.errors.textContent = saved ? `"${def.name}" is live (scene ${this.sceneIndex(def.name) + 1}).` : `"${def.name}" is live, but could not be saved (browser storage unavailable).`;
    this.errors.className = 'ok';
    this.onChange();
  }

  private remove(id: string) {
    const def = this.library.find((d) => d.id === id);
    if (!def) return;
    this.renderer.removeScene(this.sceneIndex(def.name));
    this.library = this.library.filter((d) => d !== def);
    saveLibrary(this.library);
    if (this.editing === id) this.edit(null);
    else this.renderList();
    this.onChange();
  }

  private install(def: CustomShaderDef) {
    this.renderer.addScene(this.entry(def));
  }

  private entry(def: CustomShaderDef) {
    return { name: def.name, create: () => createCustomScene(def, this.deps), custom: true };
  }

  private sceneIndex(name: string) {
    return this.renderer.scenes.findIndex((s) => s.name === name);
  }

  private uniqueName(base: string, selfId?: string) {
    const self = this.library.find((d) => d.id === selfId);
    const taken = new Set(this.renderer.scenes.map((s) => s.name).filter((n) => n !== self?.name));
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
    return name;
  }

  private showProblems(problems: ShaderProblem[]) {
    this.errors.className = problems.length ? 'bad' : '';
    this.errors.replaceChildren(
      ...problems.map((p) => {
        const row = document.createElement(p.line ? 'button' : 'div');
        row.textContent = p.line ? `Line ${p.line}: ${p.message}` : p.message;
        if (p.line) row.onclick = () => this.selectLine(p.line);
        return row;
      }),
    );
  }

  private selectLine(line: number) {
    const lines = this.src.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    this.src.focus();
    this.src.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    // Scroll the line into view (approximate: line height from the computed style).
    const lh = parseFloat(getComputedStyle(this.src).lineHeight) || 16;
    this.src.scrollTop = Math.max(0, (line - 3) * lh);
  }

  private renderList() {
    this.list.replaceChildren(
      ...this.library.map((d) => {
        const li = document.createElement('li');
        const pick = document.createElement('button');
        pick.textContent = `${this.sceneIndex(d.name) + 1}. ${d.name}`;
        pick.title = d.credit ? `Credit: ${d.credit}` : 'Show and edit';
        if (d.id === this.editing) pick.setAttribute('aria-pressed', 'true');
        pick.onclick = () => {
          this.renderer.setScene(this.sceneIndex(d.name));
          this.edit(d.id);
          this.onChange();
        };
        const del = document.createElement('button');
        del.textContent = '×';
        del.title = `Remove ${d.name}`;
        del.onclick = () => this.remove(d.id);
        li.append(pick, del);
        return li;
      }),
    );
  }

  private q<T extends HTMLElement = HTMLElement>(sel: string) {
    return document.querySelector<T>(sel)!;
  }
}
