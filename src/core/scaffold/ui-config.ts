import * as ts from 'typescript';
import { CRUD_THEME_SLOTS, ModelUIConfig, SwallowKitConfig } from '../../types';
import { toKebabCase } from './model-parser';

export function modelUI(config: SwallowKitConfig, name: string): ModelUIConfig {
  return config.ui?.models?.[name] ?? {};
}
export function modelUIPath(config: SwallowKitConfig, name: string): string {
  return modelUI(config, name).basePath ?? `/${toKebabCase(name)}`;
}
const staticPath = /^\/(?:[A-Za-z0-9_-]+)(?:\/[A-Za-z0-9_-]+)*$/;
export function validateUIConfig(config: SwallowKitConfig): string[] {
  const errors: string[] = [];
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (config.ui === undefined) return errors;
  if (!object(config.ui) || Object.keys(config.ui).some(k => k !== 'models') || (config.ui.models !== undefined && !object(config.ui.models))) return ['ui: expected { models: { ModelName: { basePath, classNames, navigation } } }'];
  const paths: string[] = [];
  for (const [name, ui] of Object.entries(config.ui.models ?? {})) {
    const key = `ui.models.${name}`;
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || !object(ui)) { errors.push(`${key}: expected a PascalCase model name and UI object`); continue; }
    for (const field of Object.keys(ui)) if (!['basePath', 'classNames', 'navigation'].includes(field)) errors.push(`${key}.${field}: unknown setting`);
    const base = ui.basePath ?? `/${toKebabCase(name)}`;
    if (typeof base !== 'string' || !staticPath.test(base) || ['api', 'login', '_next', '.auth'].includes(base.split('/')[1].toLowerCase()) || (typeof base === 'string' && base.split('/').some(segment => segment.startsWith('_') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(segment)))) errors.push(`${key}.basePath: use an absolute static path outside reserved routes, without trailing slash`);
    else {
      const lower = base.toLowerCase();
      if (paths.some(p => p === lower || p.startsWith(lower + '/') || lower.startsWith(p + '/'))) errors.push(`${key}.basePath: overlaps another model UI route`);
      paths.push(lower);
    }
    if (ui.classNames !== undefined) {
      if (!object(ui.classNames)) errors.push(`${key}.classNames: expected an object`);
      else for (const [slot, value] of Object.entries(ui.classNames)) if (!(CRUD_THEME_SLOTS as readonly string[]).includes(slot) || typeof value !== 'string') errors.push(`${key}.classNames.${slot}: expected a supported theme slot and CSS class string`);
    }
    if (ui.navigation !== undefined) {
      if (!object(ui.navigation)) errors.push(`${key}.navigation: expected an object`);
      else for (const [target, value] of Object.entries(ui.navigation)) {
        const keys = ['listBack', 'detailBack', 'createCancel', 'createSuccess', 'editCancel', 'editSuccess'];
        const allowId = ['detailBack', 'editCancel', 'editSuccess'].includes(target);
        const normalized = typeof value === 'string' && allowId ? value.replace(/\{id\}/g, 'id') : value;
        if (!keys.includes(target) || typeof normalized !== 'string' || (normalized !== '/' && !staticPath.test(normalized))) errors.push(`${key}.navigation.${target}: use a same-origin static path; {id} is supported only for detailBack/editCancel/editSuccess`);
      }
    }
  }
  return errors;
}

/** Emit a path expression, encoding an ID as one route segment. Never evaluate config as code. */
export function uiTarget(target: string, id: string): string {
  return target.split('{id}').map(part => JSON.stringify(part)).join(` + encodeURIComponent(${id}) + `);
}

/** Apply optional presentation settings to the shared CRUD templates before framework adaptation. */
export function configureUI(source: string, page: 'list' | 'detail' | 'form' | 'new' | 'edit', name: string, ui: ModelUIConfig): string {
  const old = `/${toKebabCase(name)}`;
  const base = ui.basePath ?? old;
  const nav = ui.navigation ?? {};
  // Replace only UI paths; /api/... and relative component imports remain unchanged.
  source = source.replace(new RegExp("(['\"`])" + old + "(?=[/\"'`])", 'g'), (_match, quote: string) => quote + base);
  source = source.replace(/\$\{(id|initialData!\.id|item\.id|[A-Za-z][A-Za-z0-9]*\.id)\}/g, '${encodeURIComponent($1)}');
  if (page === 'list' && nav.listBack) source = source.replace('href="/"', `href={${uiTarget(nav.listBack, "''")}}`);
  if (page === 'detail' && nav.detailBack) source = source.replace(`href="${base}"`, `href={${uiTarget(nav.detailBack, "params.id as string")}}`);
  if (page === 'form') {
    const success = `isEdit ? (${uiTarget(nav.editSuccess ?? base, 'initialData!.id')}) : (${uiTarget(nav.createSuccess ?? base, "''")})`;
    const cancel = `isEdit ? (${uiTarget(nav.editCancel ?? base, 'initialData!.id')}) : (${uiTarget(nav.createCancel ?? base, "''")})`;
    source = source.replace(`router.push('${base}');`, `router.push(${success});`);
    source = source.replace(`onClick={() => router.push('${base}')}`, `onClick={() => router.push(${cancel})}`);
  }
  if (ui.classNames) {
    source = source.replace(/alert\((?:`Error: \$\{err instanceof Error \? err.message : String\(err\)\}`|crudText\.text\('error', \{ message: err instanceof Error \? err\.message : String\(err\) \}\))\);/g,
      page === 'form' ? 'setErrors({ _form: err instanceof Error ? err.message : String(err) });' : 'setError(err instanceof Error ? err.message : String(err));');
    if (page === 'form') source = source.replace(/<form onSubmit=\{handleSubmit\} className="space-y-6"[^>]*>/, '$&\n      {errors._form && <p role="alert" className="text-red-600">{errors._form}</p>}');
    const slots: Record<string, string> = { h1: 'heading', h2: 'heading', h3: 'heading', table: 'table', thead: 'tableHead', tr: 'row', th: 'headerCell', td: 'cell', label: 'label', input: 'input', textarea: 'input', select: 'input', button: 'button', Link: 'link', form: 'form', div: 'panel', p: 'text', span: 'text', dt: 'label', dd: 'text', dl: 'panel' };
    const file = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const changes: Array<{ start: number; end: number; text: string }> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        for (const attr of node.attributes.properties) {
          if (!ts.isJsxAttribute(attr) || attr.name.getText(file) !== 'className' || !attr.initializer || !ts.isStringLiteral(attr.initializer)) continue;
          const classes = attr.initializer.text;
          const slot = /text-red|bg-red/.test(classes) ? 'error' : /container|min-h-screen/.test(classes) ? 'container' : slots[node.tagName.getText(file)] ?? 'text';
          changes.push({ start: attr.initializer.getStart(file), end: attr.initializer.end, text: `{${JSON.stringify(ui.classNames?.[slot as keyof typeof ui.classNames] ?? '')}}` });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const change of changes.sort((a, b) => b.start - a.start)) source = source.slice(0, change.start) + change.text + source.slice(change.end);
  }
  return source;
}
