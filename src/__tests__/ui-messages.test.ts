import * as ts from "typescript";
import { createBasicModelInfo } from "./fixtures";
import { configureUI } from "../core/scaffold/ui-config";
import { generateDetailPage, generateFormComponent, generateListPage } from "../core/scaffold/ui-generator";
import { CrudPageText, findMissingCrudMessages, generateCrudMessagesRuntime } from "../core/scaffold/ui-messages";

const model = createBasicModelInfo({
  name: "Article",
  schemaName: "Article",
  fields: [
    { name: "id", type: "string", isArray: false, isOptional: false },
    { name: "sourceUrls", type: "string", isArray: true, isOptional: false },
    { name: "status", type: "string", isArray: false, isOptional: false, enumValues: ["draft", "in-review"] },
  ],
});

function loadRuntime(): any {
  const code = ts.transpileModule(generateCrudMessagesRuntime(), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", code)(module, module.exports);
  return module.exports;
}

describe("CRUD message lookup", () => {
  const runtime = loadRuntime();
  const target = { name: "Article", item: "article" };

  it("prefers model text, then common text, then the built-in default", () => {
    const text = runtime.createCrudText({
      common: { delete: "削除", empty: "{name}はまだありません", error: "エラー: {message}" },
      models: { Article: { name: "記事", delete: "記事を削除" } },
    }, target);
    expect(text.text("delete")).toBe("記事を削除");
    expect(text.text("empty")).toBe("記事はまだありません");
    expect(text.text("error", { message: "通信に失敗 {name}" })).toBe("エラー: 通信に失敗 {name}");
    expect(text.text("cancel")).toBe("Cancel");
    expect(runtime.createCrudText({}, target).text("empty")).toBe("No articles found. Create your first one!");
  });

  it("changes only how enum values are displayed", () => {
    const text = runtime.createCrudText({ models: { Article: { fields: { status: { options: { draft: "下書き" } } } } } }, target);
    expect(text.option("status", "draft")).toBe("下書き");
    expect(text.option("status", ["draft", "in-review"])).toBe("下書き, in-review");
    const form = generateFormComponent(model, "@app/shared", new CrudPageText(model, true));
    expect(form).toContain(`<option value="draft">{crudText.option('status', 'draft')}</option>`);
  });
});

describe("CRUD pages with a dictionary", () => {
  const generate = (enabled: boolean) => {
    const text = new CrudPageText(model, enabled);
    return {
      text,
      list: generateListPage(model, "@app/shared", undefined, text),
      detail: generateDetailPage(model, "@app/shared", undefined, text),
      form: generateFormComponent(model, "@app/shared", text),
    };
  };

  it("leaves no built-in text in the pages and reuses the text for accessible names", () => {
    const { list, detail, form } = generate(true);
    for (const page of [list, detail, form]) {
      expect(page).not.toMatch(/>\s*(Create New|Edit|Delete|View|Cancel|Actions|sourceUrls|Loading\.\.\.)\s*</);
      expect(page).not.toMatch(/Are you sure|Failed to (?:fetch a|save|delete)|選択してください|カンマ区切りで入力/);
    }
    for (const key of ["view", "edit", "delete", "createNew", "listTitle"]) expect(list).toContain(`aria-label={crudText.text('${key}')}`);
    expect(form).toContain("aria-label={isEdit ? crudText.text('editTitle') : crudText.text('createTitle')}");
    expect(form).toContain("aria-describedby={crudText.description('status') ? 'status-description' : undefined}");
    expect(form).toContain("placeholder={crudText.placeholder('sourceUrls') ?? crudText.text('arrayPlaceholder')}");
  });

  it("does not reference the dictionary without one", () => {
    const { list, detail, form } = generate(false);
    for (const page of [list, detail, form]) expect(page).not.toMatch(/crudText|aria-label|aria-describedby/);
  });

  it("keeps themed inline errors when text comes from the dictionary", () => {
    const { list, form } = generate(true);
    const ui = { classNames: { error: "app-error" } };
    for (const page of [configureUI(list, "list", model.name, ui), configureUI(form, "form", model.name, ui)]) expect(page).not.toContain("alert(");
    expect(configureUI(form, "form", model.name, ui)).toContain('{errors._form && <p role="alert"');
  });

  it("lists missing entries, and stays silent about parts it cannot read statically", () => {
    const { text } = generate(true);
    const missing = (body: string) => findMissingCrudMessages(body, model, text);
    const all = missing("export const crudMessages = {};");
    expect(all).toEqual(expect.arrayContaining(["name", "delete", "arrayHint", "fields.sourceUrls.label", "fields.status.options.in-review"]));
    expect(all).not.toContain("jsonHint");

    const partial = missing(`
const status = { label: '状態', options: { draft: '下書き', 'in-review': '確認中' } } as const;
export const crudMessages = defineCrudMessages<X>({ common: { delete: '削除' }, models: { Article: { name: '記事', fields: { id: { label: 'ID' }, status } } } });`);
    expect(partial).toContain("fields.sourceUrls.label");
    expect(partial.filter((entry) => /delete$|status|^name$|\.id\./.test(entry))).toEqual([]);

    expect(missing("import { shared } from './shared'; export const crudMessages = { common: shared, models: { Article: { ...shared, fields: shared } } };")).toEqual([]);
    expect(missing("import { shared } from './shared'; export const crudMessages = { common: shared, models: { Article: { fields: {} } } };"))
      .toEqual(["name", "fields.sourceUrls.label", "fields.status.label", "fields.status.options.draft", "fields.status.options.in-review", "fields.id.label"]);
    expect(() => missing("export const messages = {};")).toThrow(/does not export a crudMessages constant/);
  });
});
