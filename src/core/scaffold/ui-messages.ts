import * as ts from "typescript";
import { MachineCommandError } from "../../machine/errors";
import { FieldInfo, getModelApiRoute, ModelInfo } from "./model-parser";

/** Application-owned dictionary. Its presence opts generated CRUD pages into replaceable text. */
export const CRUD_MESSAGES_PATH = "lib/crud-messages.ts";
/** Generated types, defaults, and lookup used by the dictionary and the CRUD pages. */
export const CRUD_MESSAGES_RUNTIME_PATH = "lib/crud-messages-runtime.ts";

/**
 * Built-in text. Pages without a dictionary contain it literally; pages with one fall back to it.
 * {name} is the model name; {item} / {items} are the singular / plural route names.
 */
export const CRUD_TEXT_DEFAULTS = {
  listTitle: "{name}",
  detailTitle: "{name} Details",
  createTitle: "Create New {name}",
  editTitle: "Edit {name}",
  home: "Home",
  backToList: "Back to list",
  createNew: "Create New",
  view: "View",
  edit: "Edit",
  delete: "Delete",
  actions: "Actions",
  create: "Create",
  update: "Update",
  saving: "Saving...",
  cancel: "Cancel",
  loading: "Loading...",
  empty: "No {items} found. Create your first one!",
  confirmDelete: "Are you sure you want to delete this item?",
  error: "Error: {message}",
  notFound: "{name} not found",
  fetchListFailed: "Failed to fetch {items}",
  fetchFailed: "Failed to fetch {item}",
  saveFailed: "Failed to save {item}",
  deleteFailed: "Failed to delete {item}",
  authenticationRequired: "Authentication required",
  invalidJson: "Invalid JSON",
  selectPlaceholder: "選択してください",
  multipleHint: "(複数選択可)",
  jsonHint: "(JSON)",
  arrayHint: "(カンマ区切りで入力)",
  arrayPlaceholder: "例: item1, item2, item3",
} as const;

export type CrudTextKey = keyof typeof CRUD_TEXT_DEFAULTS;

const ERROR_MESSAGE = "err instanceof Error ? err.message : String(err)";
const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/**
 * Emits page text for the CRUD templates: the built-in text itself, or a dictionary lookup when the
 * application has one. Records the text used so the plan can report what the dictionary lacks.
 */
export class CrudPageText {
  readonly usedText = new Set<CrudTextKey>();
  readonly usedFields = new Map<string, Set<string>>();

  constructor(private readonly model: ModelInfo, readonly enabled = false) {}

  /** Text in JSX children. */
  jsx(key: CrudTextKey): string {
    return this.enabled ? `{${this.lookup(key)}}` : this.builtIn(key);
  }

  /** Text as a JavaScript expression. */
  js(key: CrudTextKey): string {
    return this.enabled ? this.lookup(key) : quote(this.builtIn(key));
  }

  attribute(name: string, key: CrudTextKey): string {
    return this.enabled ? `${name}={${this.lookup(key)}}` : `${name}="${this.builtIn(key)}"`;
  }

  /** Accessible name matching the visible text; only emitted with a dictionary to keep existing output. */
  aria(key: CrudTextKey): string {
    return this.enabled ? ` aria-label={${this.lookup(key)}}` : "";
  }

  formAria(): string {
    return this.enabled ? ` aria-label={isEdit ? ${this.lookup("editTitle")} : ${this.lookup("createTitle")}}` : "";
  }

  caughtError(): string {
    return this.enabled ? this.lookup("error", ERROR_MESSAGE) : `\`Error: \${${ERROR_MESSAGE}}\``;
  }

  errorJsx(expression: string): string {
    return this.enabled ? `{${this.lookup("error", expression)}}` : `Error: {${expression}}`;
  }

  label(field: FieldInfo, fallback: string): string {
    this.useField(field);
    return this.enabled ? `{crudText.label(${quote(field.name)}, ${quote(fallback)})}` : fallback;
  }

  /** A stored value shown on a page. Only the display changes; the value itself never does. */
  value(field: FieldInfo, expression: string): string {
    return this.enabled && field.enumValues?.length ? `{crudText.option(${quote(field.name)}, ${expression})}` : `{String(${expression})}`;
  }

  option(field: FieldInfo, value: string): string {
    return this.enabled ? `{crudText.option(${quote(field.name)}, ${quote(value)})}` : value;
  }

  selectPlaceholder(field: FieldInfo): string {
    return this.enabled
      ? `{crudText.placeholder(${quote(field.name)}) ?? ${this.lookup("selectPlaceholder")}}`
      : this.builtIn("selectPlaceholder");
  }

  arrayPlaceholder(field: FieldInfo): string {
    return this.enabled
      ? `placeholder={crudText.placeholder(${quote(field.name)}) ?? ${this.lookup("arrayPlaceholder")}}`
      : this.attribute("placeholder", "arrayPlaceholder");
  }

  controlAttributes(field: FieldInfo, placeholder = false): string {
    if (!this.enabled) return "";
    const name = quote(field.name);
    return `\n          aria-describedby={crudText.description(${name}) ? ${quote(`${field.name}-description`)} : undefined}` +
      (placeholder ? `\n          placeholder={crudText.placeholder(${name})}` : "");
  }

  description(field: FieldInfo): string {
    if (!this.enabled) return "";
    const lookup = `crudText.description(${quote(field.name)})`;
    return `        {${lookup} && (
          <p id="${field.name}-description" className="mt-1 text-sm text-gray-500 dark:text-gray-400">{${lookup}}</p>
        )}\n`;
  }

  /** Validation message for a field name expression. */
  invalid(fieldExpression: string, messageExpression: string): string {
    return this.enabled ? `crudText.invalid(${fieldExpression}, ${messageExpression})` : messageExpression;
  }

  /** Imports and the page's lookup object, appended to the last import line. */
  header(): string {
    if (!this.enabled) return "";
    return `
import { crudMessages } from '@/lib/crud-messages';
import { createCrudText } from '@/lib/crud-messages-runtime';

const crudText = createCrudText(crudMessages, { name: ${quote(this.model.name)}, item: ${quote(getModelApiRoute(this.model.name))} });`;
  }

  private builtIn(key: CrudTextKey): string {
    const item = getModelApiRoute(this.model.name);
    const params: Record<string, string> = { name: this.model.name, item, items: `${item}s` };
    return CRUD_TEXT_DEFAULTS[key].replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match);
  }

  private lookup(key: CrudTextKey, message?: string): string {
    this.usedText.add(key);
    return `crudText.text(${quote(key)}${message ? `, { message: ${message} }` : ""})`;
  }

  private useField(field: FieldInfo): void {
    this.usedFields.set(field.name, new Set(field.enumValues ?? []));
  }
}

export function generateCrudMessagesRuntime(): string {
  return `// Generated by SwallowKit. Do not edit: write application text in ./crud-messages.ts.

const defaults = ${JSON.stringify(CRUD_TEXT_DEFAULTS, null, 2)};

export type CrudTextKey = keyof typeof defaults;
/** Buttons, headings, states, confirmations, and errors. {name} is the model's display name. */
export type CrudTexts = { [Key in CrudTextKey]?: string };

type ElementOf<Value> = NonNullable<Value> extends readonly (infer Item)[] ? NonNullable<Item> : NonNullable<Value>;
type OptionLabels<Value> = unknown extends Value
  ? Record<string, string>
  : { [Option in Extract<ElementOf<Value>, string>]?: string };

export interface CrudFieldMessages<Value = unknown> {
  label?: string;
  description?: string;
  placeholder?: string;
  /** Replaces every validation message of this field. */
  invalid?: string;
  /** Display names of enum values. The stored values do not change. */
  options?: OptionLabels<Value>;
}

export type CrudModelMessages<Model = Record<string, unknown>> = CrudTexts & {
  /** Display name of the model, used for {name}. */
  name?: string;
  fields?: { [Field in keyof Model]?: CrudFieldMessages<Model[Field]> };
};

export interface CrudMessages {
  common?: CrudTexts;
  models?: Record<string, CrudModelMessages | undefined>;
}

/** Type-check a dictionary against the shared Zod types, e.g. defineCrudMessages<{ Todo: Todo }>({ ... }). */
export function defineCrudMessages<Models extends object = Record<string, Record<string, unknown>>>(messages: {
  common?: CrudTexts;
  models?: { [Name in keyof Models]?: CrudModelMessages<Models[Name]> };
}): CrudMessages {
  return messages as CrudMessages;
}

/** Look up text for one model: model text, then common text, then the built-in default. */
export function createCrudText(messages: CrudMessages, model: { name: string; item: string }) {
  const own = messages.models?.[model.name];
  const params: Record<string, string> = {
    name: own?.name ?? model.name,
    item: own?.name ?? model.item,
    items: own?.name ?? \`\${model.item}s\`,
  };
  const field = (name: string): CrudFieldMessages | undefined => own?.fields?.[name];
  const optionLabel = (name: string, value: unknown): string => field(name)?.options?.[String(value)] ?? String(value);

  return {
    text(key: CrudTextKey, extra: Record<string, string> = {}): string {
      const template: string = own?.[key] ?? messages.common?.[key] ?? defaults[key];
      return template.replace(/\\{(\\w+)\\}/g, (match, name: string) => extra[name] ?? params[name] ?? match);
    },
    label: (name: string, fallback: string): string => field(name)?.label ?? fallback,
    description: (name: string): string | undefined => field(name)?.description,
    placeholder: (name: string): string | undefined => field(name)?.placeholder,
    invalid: (name: string, message: string): string => field(name)?.invalid ?? message,
    option: (name: string, value: unknown): string =>
      Array.isArray(value) ? value.map((item) => optionLabel(name, item)).join(', ') : optionLabel(name, value),
  };
}
`;
}

/** Entries of an object literal. `open` means a spread or computed key may add entries we cannot see. */
interface LiteralEntries {
  entries: Map<string, ts.Expression>;
  open: boolean;
}

function invalidDictionary(reason: string): MachineCommandError {
  return new MachineCommandError(
    "ui-messages-invalid",
    `${CRUD_MESSAGES_PATH}: ${reason} No artifacts were written. Export the dictionary as "export const crudMessages = defineCrudMessages<...>({ common: { ... }, models: { ... } });".`,
    { filePath: CRUD_MESSAGES_PATH },
    "blocked"
  );
}

/**
 * Report built-in text a page would still show because the dictionary has no entry for it.
 * The dictionary is read statically; anything it builds dynamically is not reported as missing.
 */
export function findMissingCrudMessages(source: string, model: ModelInfo, text: CrudPageText): string[] {
  const file = ts.createSourceFile(CRUD_MESSAGES_PATH, source, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression>();
  let exported = false;
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      constants.set(declaration.name.text, declaration.initializer);
      if (declaration.name.text === "crudMessages" &&
          statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) exported = true;
    }
  }
  if (!exported) throw invalidDictionary("it does not export a crudMessages constant.");

  const unwrap = (expression: ts.Expression | undefined, seen = new Set<string>()): ts.Expression | undefined => {
    if (!expression) return undefined;
    if (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression)) return unwrap(expression.expression, seen);
    if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === "defineCrudMessages") return unwrap(expression.arguments[0], seen);
    if (ts.isIdentifier(expression) && constants.has(expression.text) && !seen.has(expression.text)) {
      return unwrap(constants.get(expression.text), new Set(seen).add(expression.text));
    }
    return expression;
  };
  const read = (expression: ts.Expression | undefined): LiteralEntries => {
    const result: LiteralEntries = { entries: new Map(), open: false };
    const literal = unwrap(expression);
    if (!literal) return result;
    if (!ts.isObjectLiteralExpression(literal)) return { ...result, open: true };
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = read(property.expression);
        spread.entries.forEach((value, key) => result.entries.set(key, value));
        result.open ||= spread.open;
      } else if (ts.isShorthandPropertyAssignment(property)) {
        result.entries.set(property.name.text, property.name);
      } else if (ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name))) {
        result.entries.set(property.name.text, property.initializer);
      } else {
        result.open = true;
      }
    }
    return result;
  };
  /** A child of an entry that may exist but is not visible is itself not fully visible. */
  const child = (parent: LiteralEntries, key: string): LiteralEntries => {
    const value = parent.entries.get(key);
    return value ? read(value) : { entries: new Map(), open: parent.open };
  };
  const lacks = (candidate: LiteralEntries, key: string) => !candidate.entries.has(key) && !candidate.open;

  const root = read(constants.get("crudMessages"));
  const common = child(root, "common");
  const own = child(child(root, "models"), model.name);
  const fields = child(own, "fields");

  const missing: string[] = [];
  if (lacks(own, "name")) missing.push("name");
  for (const key of Object.keys(CRUD_TEXT_DEFAULTS) as CrudTextKey[]) {
    if (text.usedText.has(key) && lacks(own, key) && lacks(common, key)) missing.push(key);
  }
  for (const [name, options] of text.usedFields) {
    const messages = child(fields, name);
    if (lacks(messages, "label")) missing.push(`fields.${name}.label`);
    const labels = child(messages, "options");
    for (const option of options) if (lacks(labels, option)) missing.push(`fields.${name}.options.${option}`);
  }
  return missing;
}

export function buildMissingCrudMessagesWarning(modelName: string, missing: string[]): string {
  return `ui-messages-missing: ${CRUD_MESSAGES_PATH} has no text for ${modelName}: ${missing.join(", ")}. ` +
    "The generated pages show the built-in text for these. Operation text can also be set once in common.";
}
