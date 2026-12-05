import * as ts from 'typescript';
import { z } from 'zod/v4';
import { createBasicModelInfo } from './fixtures';
import { configureUI, validateUIConfig } from '../core/scaffold/ui-config';
import { generateListPage, generateDetailPage, generateFormComponent, generateNewPage, generateEditPage } from '../core/scaffold/ui-generator';
import { adaptReactPage } from '../core/scaffold/react-ui-generator';
import { ModelUIConfig } from '../types';

const model = createBasicModelInfo({ name: 'EditorialBrief', schemaName: 'EditorialBrief', fields: [
  { name: 'id', type: 'string', isArray: false, isOptional: false },
  { name: 'title', type: 'string', isArray: false, isOptional: false },
] });
const base = '/owner/editorial-brief';
const ui: ModelUIConfig = { basePath: base, classNames: { heading: 'editor-heading', input: 'editor-input', link: 'editor-link', error: 'editor-error' }, navigation: { listBack: '/owner', detailBack: base, createCancel: base, createSuccess: base, editCancel: base + '/{id}', editSuccess: base + '/{id}' } };

describe('CRUD UI configuration validation', () => {
  it.each(['/api/items', '//evil.test', '/owner/../other', '/owner/[id]', '/owner/', '/owner?x=1', '/owner/new route', '/_next/items', '/owner/_private', '/CON'])('rejects unsafe base %s', basePath => {
    expect(validateUIConfig({ ui: { models: { EditorialBrief: { basePath } } } }).length).toBeGreaterThan(0);
  });
  it('rejects overlapping routes, unknown settings and invalid navigation', () => {
    expect(validateUIConfig({ ui: { models: { One: { basePath: '/owner' }, Two: { basePath: '/owner/two' } } } })).not.toEqual([]);
    for (const value of ['https://evil.test', '//evil.test', '/owner/{bad}', '/owner/../x', '/owner/{id}']) expect(validateUIConfig({ ui: { models: { One: { navigation: { createSuccess: value } } } } })).not.toEqual([]);
    expect(validateUIConfig({ ui: { models: { EditorialBrief: ui } } })).toEqual([]);
  });
  it('keeps lowercase model API URLs independent of the UI path', () => {
    const source = configureUI("fetch('/api/todo'); router.push('/todo');", 'new', 'Todo', { basePath: '/owner/tasks' });
    expect(source).toBe("fetch('/api/todo'); router.push('/owner/tasks');");
  });
});

describe.each(['nextjs', 'react'])('generated themed CRUD handlers %s', frontend => {
  const id = 'brief /?#日本語';
  const record = { id, title: 'Brief' };
  const schemas = { EditorialBrief: z.object({ id: z.string(), title: z.string().min(1) }) };
  let states: any[], hook: number;
  const navigate = jest.fn();
  const fetchMock = jest.fn();
  const alertMock = jest.fn();
  const confirmMock = jest.fn();
  function load(source: string): any {
    const module = { exports: {} as any };
    const jsx = (type: any, props: any) => ({ type, props });
    const requireFixture = (name: string): any => {
      if (name === 'react') return { useState(initial: any) { const index = hook++; if (!(index in states)) states[index] = initial; return [states[index], (value: any) => { states[index] = value; }]; }, useEffect() {} };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'next/navigation') return { useRouter: () => ({ push: navigate }), useParams: () => ({ id }) };
      if (name === 'react-router-dom') return { Link: 'a', useNavigate: () => navigate, useParams: () => ({ id }) };
      if (name === 'next/link') return { __esModule: true, default: 'a' };
      if (name === '@fixture/shared') return schemas;
      if (name.includes('Form')) return { __esModule: true, default: 'Form' };
      return require(name);
    };
    const code = ts.transpileModule(frontend === 'react' ? adaptReactPage(source) : source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    new Function('require', 'module', 'exports', 'fetch', 'alert', 'confirm', code)(requireFixture, module, module.exports, fetchMock, alertMock, confirmMock);
    return module.exports.default;
  }
  function find(tree: any, predicate: (node: any) => boolean): any {
    if (!tree || typeof tree !== 'object') return undefined;
    if (predicate(tree)) return tree;
    for (const child of [tree.props?.children].flat(Infinity)) { const found = find(child, predicate); if (found) return found; }
  }
  const render = (component: any, props = {}) => { hook = 0; return component(props); };
  beforeEach(() => { states = []; hook = 0; navigate.mockReset(); fetchMock.mockReset(); alertMock.mockReset(); confirmMock.mockReset().mockReturnValue(true); fetchMock.mockImplementation(async () => ({ ok: true, json: async () => record })); });
  it('renders list and detail links with encoded IDs and updates a deleted list row', async () => {
    const List = load(configureUI(generateListPage(model, '@fixture/shared'), 'list', model.name, ui));
    states = [[record], false, null];
    const list = render(List);
    const href = (node: any) => node.props?.href ?? node.props?.to;
    expect(find(list, node => href(node) === '/owner')).toBeDefined();
    expect(find(list, node => href(node) === base + '/' + encodeURIComponent(id))).toBeDefined();
    await find(list, node => node.type === 'button').props.onClick();
    expect(confirmMock).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/editorialBrief/'), { method: 'DELETE' });
    expect(states[0]).toEqual([]);
    states = [record, false, null];
    const Detail = load(configureUI(generateDetailPage(model, '@fixture/shared'), 'detail', model.name, ui));
    const detail = render(Detail);
    expect(find(detail, node => href(node) === base)).toBeDefined();
    expect(find(detail, node => href(node) === base + '/' + encodeURIComponent(id) + '/edit')).toBeDefined();
  });
  it.each([false, true])('validates and saves a form and follows cancel/success targets (edit=%s)', async isEdit => {
    const Form = load(configureUI(generateFormComponent(model, '@fixture/shared'), 'form', model.name, ui));
    const props = isEdit ? { initialData: record, isEdit: true } : {};
    let form = render(Form, props);
    const expected = isEdit ? base + '/' + encodeURIComponent(id) : base;
    find(form, node => node.type === 'button' && node.props.type === 'button').props.onClick();
    expect(navigate).toHaveBeenLastCalledWith(expected);
    navigate.mockClear();
    if (!isEdit) {
      await form.props.onSubmit({ preventDefault() {} });
      expect(fetchMock).not.toHaveBeenCalled();
      form = render(Form, props);
      expect(find(form, node => node.props?.className === 'editor-error')).toBeDefined();
      find(form, node => node.type === 'input' && node.props.name === 'title').props.onChange({ target: { value: 'New brief' } });
      form = render(Form, props);
    }
    await form.props.onSubmit({ preventDefault() {} });
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('/api/editorialBrief'), expect.objectContaining({ method: isEdit ? 'PUT' : 'POST' }));
    expect(navigate).toHaveBeenLastCalledWith(expected);
  });
  it('keeps a failed save on the form with a themed inline error', async () => {
    const Form = load(configureUI(generateFormComponent(model, '@fixture/shared'), 'form', model.name, ui));
    const props = { initialData: record, isEdit: true };
    const form = render(Form, props);
    fetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({ error: 'Save denied' }) }));
    await form.props.onSubmit({ preventDefault() {} });
    expect(navigate).not.toHaveBeenCalled();
    expect(alertMock).not.toHaveBeenCalled();
    const error = find(render(Form, props), node => node.props?.role === 'alert');
    expect(error.props.className).toBe('editor-error');
    expect(error.props.children).toBe('Save denied');
  });
  it('renders create and edit pages with the application heading theme', () => {
    const New = load(configureUI(generateNewPage(model), 'new', model.name, ui));
    expect(find(render(New), node => node.type === 'h1').props.className).toBe('editor-heading');
    states = [record, false];
    const Edit = load(configureUI(generateEditPage(model, '@fixture/shared'), 'edit', model.name, ui));
    expect(find(render(Edit), node => node.type === 'h1').props.className).toBe('editor-heading');
  });
});
