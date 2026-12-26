# Scaffold guide

The same scaffold/plan/apply commands support React. React writes managed BFF
handlers to `bff/src/{model}/index.ts`, HTTP registrations to
`bff/{model}/function.json`, and React Router pages to `src/pages/{model}/`.
Backend generation and schemas are unchanged. See the [React guide](./react-guide.md);
`app/` paths in the examples below are specific to Next.js.

Generate CRUD operations from Zod schemas. This command creates Azure Functions backend handlers, Next.js BFF API routes, React UI pages, and Cosmos DB infrastructure — all typed from a single schema file.

For C# or Python backends, it also exports an OpenAPI document and generates native schema assets.

For schema design concepts, see [Core concepts](/en/concepts).

## Quick start

### 1. Create Model Template

Use `create-model` to generate a model template with `id`, `createdAt`, and
`updatedAt` fields and register its Cosmos container migration. This does not
deploy Azure resources or generate CRUD:

::: code-group
```bash [npm]
npx swallowkit create-model product
```
```bash [pnpm]
pnpm exec swallowkit create-model product
```
:::

This generates `shared/models/product.ts`:

```typescript
import { z } from 'zod/v4';

// Product model
export const product = z.object({
  id: z.string(),
  name: z.string().min(1),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type Product = z.infer<typeof product>;
```

💡 **Create multiple models at once**:

::: code-group
```bash [npm]
npx swallowkit create-model user post comment
```
```bash [pnpm]
pnpm exec swallowkit create-model user post comment
```
:::

### 2. Customize Your Model

Edit the generated file to add your required fields:

```typescript
// shared/models/product.ts
import { z } from 'zod/v4';

export const product = z.object({
  id: z.string(),
  name: z.string().min(1, "Product name is required"),
  price: z.number().min(0, "Price must be positive"),
  category: z.enum(["electronics", "clothing", "books", "other"]),
  isActive: z.boolean().default(true),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type Product = z.infer<typeof product>;
```

Persistent models must declare a required `id: z.string()`. Add `createdAt` and `updatedAt` as optional fields when needed.

#### SwallowKit-managed fields

Standard forms do not expose `id`, `createdAt`, or `updatedAt` as inputs, and the BFF removes them during request validation.
On creation, the backend sets the ID and timestamps. On update, it uses the URL ID, retains the existing creation time, and updates the modification time.
If you call standalone Functions directly rather than through the BFF, check the generated handler for your backend language. For example, the TypeScript create handler accepts a body ID when one is supplied.

### 3. Run Scaffold Command

::: code-group
```bash [npm]
npx swallowkit scaffold shared/models/product.ts
```
```bash [pnpm]
pnpm exec swallowkit scaffold shared/models/product.ts
```
:::

### 4. Generated Files

The scaffold command generates the following files:

**Azure Functions (Backend):**
- TypeScript backend: `functions/src/product.ts` - CRUD Azure Functions
- C# backend: `functions/Crud/ProductCrudFunctions.cs` - starter CRUD handlers
- Python backend: `functions/blueprints/product.py` - starter CRUD blueprint

**Next.js BFF API Routes:**
- `app/api/product/route.ts` - GET (list) and POST (create) endpoints
- `app/api/product/[id]/route.ts` - GET, PUT, DELETE endpoints for single item

**UI Components:**
- `app/product/page.tsx` - List page with table view
- `app/product/[id]/page.tsx` - Detail page
- `app/product/new/page.tsx` - Create new item page
- `app/product/[id]/edit/page.tsx` - Edit existing item page
- `app/product/_components/ProductForm.tsx` - Reusable form component

**Configuration:**
- `lib/scaffold-config.ts` - Navigation menu configuration

**Infrastructure (Cosmos DB):**
- `infra/migrations/<version>-create-product-container/main.bicep` - Cosmos DB container definition generated from the model schema

**OpenAPI export for C#/Python backends:**
- `functions/openapi/product.openapi.json` - OpenAPI exported from the Zod model graph
- `functions/generated/csharp-models/` or `functions/generated/python-models/` - native-generated backend schema assets

### Backend Language Behavior

- `typescript`: the generated Functions handlers import the shared Zod schema package directly.
- `csharp` / `python`: the frontend and BFF still use Zod in `shared/models/`, and Scaffold exports OpenAPI and native model assets. C# CRUD validates input using the generated types. Python CRUD handles dictionaries and does not automatically invoke the generated Pydantic models; the BFF validates both with Zod.
- Re-run `swallowkit scaffold shared/models/<name>.ts` whenever the schema changes so `functions/openapi/` and `functions/generated/` stay in sync.

### 4. Access Your Application

Start the development server:

::: code-group
```bash [npm]
npx swallowkit dev
```
```bash [pnpm]
pnpm exec swallowkit dev
```
:::

Open http://localhost:3000 to see your application.

If you want the Cosmos DB Emulator to start with deterministic debug data, generate a seed environment and launch `dev` with it:

::: code-group
```bash [npm]
npx swallowkit create-dev-seeds local
# edit dev-seeds/local/*.json
npx swallowkit dev --seed-env local
```
```bash [pnpm]
pnpm exec swallowkit create-dev-seeds local
# edit dev-seeds/local/*.json
pnpm exec swallowkit dev --seed-env local
```
:::

SwallowKit will map each `{schema}.json` file to the matching Cosmos container and replace that container's local emulator data before Azure Functions starts.

<!-- 画像: ホームページのスクリーンショット。scaffold-config.tsに登録されたモデル（Product, Category, Todoなど）がカード形式で表示されている様子 -->

## Type-Appropriate UI Generation

SwallowKit automatically generates appropriate UI controls based on your Zod schema types:

### Supported Field Types

| Zod Type | Generated UI | Example |
|----------|-------------|---------|
| `z.string()` | Text input | `<input type="text">` |
| `z.number()` | Number input | `<input type="number">` |
| `z.boolean()` | Checkbox | `<input type="checkbox">` |
| `z.string()` (date format) | Text input | `<input type="text">` (ISO string) |
| `z.enum()` | Select dropdown | `<select>` with options |
| `z.array()` | Comma-separated text input | Tags: "tag1, tag2, tag3" |
| Foreign Key | Dropdown with related data | See below |
| Nested Schema (single) | Select dropdown | `category: category` |
| Nested Schema (array) | Multi-select | `tags: z.array(tag)` |

### Boolean Fields

```typescript
isActive: z.boolean().default(true)
```

Generates a checkbox:

```tsx
<input
  type="checkbox"
  checked={formData.isActive}
  onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
/>
```

### Enum Fields

```typescript
category: z.enum(["electronics", "clothing", "books", "other"])
```

Generates a dropdown:

```tsx
<select value={formData.category} onChange={...}>
  <option value="">Select an option</option>
  <option value="electronics">electronics</option>
  <option value="clothing">clothing</option>
  <option value="books">books</option>
  <option value="other">other</option>
</select>
```

### Array Fields

```typescript
tags: z.array(z.string()).optional()
```

Generates a comma-separated input:

```tsx
<input
  type="text"
  placeholder="e.g., item1, item2, item3"
  value={formData.tags}
  onChange={...}
/>
```

### Optional Fields

Fields marked with `.optional()` are not required in forms, while others have the `required` attribute.

## Nested Schema References

SwallowKit automatically detects fields that directly reference other Zod schemas and generates appropriate UI. Unlike the `categoryId: z.string()` foreign key pattern, this supports embedding Zod schema objects directly.

> **Recommended**: For parent-child relationships, prefer nested schema references over ID-based foreign keys. Nesting preserves type safety and keeps related data together in the document, which is natural for Cosmos DB's document model.

### Detected Patterns

```typescript
import { category } from './category';
import { tag } from './tag';

export const product = z.object({
  id: z.string(),
  name: z.string().min(1),
  // Single object reference (generates a select dropdown)
  category: category.optional(),
  // Array reference (generates a multi-select)
  tags: z.array(tag).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
```

### Generated UI

#### Single Object Reference

Fields like `category: category.optional()` generate a select dropdown:

```tsx
<select
  id="category"
  value={formData.categoryId}
  onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
>
  <option value="">Select an option</option>
  {categoryOptions.map((option) => (
    <option key={option.id} value={option.id}>{option.name}</option>
  ))}
</select>
```

On form submission, the selected ID is automatically converted back to an object.

#### Array Reference

Fields like `tags: z.array(tag)` generate a multi-select:

```tsx
<select
  id="tags"
  multiple
  value={formData.tagsIds}
  onChange={(e) => {
    const selected = Array.from(e.target.selectedOptions, option => option.value);
    setFormData({ ...formData, tagsIds: selected });
  }}
>
  {tagOptions.map((option) => (
    <option key={option.id} value={option.id}>{option.name}</option>
  ))}
</select>
```

#### List & Detail Display

- **Single reference**: Renders display name as `item.category?.name || '-'`
- **Array reference**: Renders as comma-separated display names `item.tags.map(ref => ref.name).join(', ')`

### Display Field Auto-Detection

SwallowKit automatically reads the referenced schema file and detects the display field in the following priority:

1. `name` field
2. `title` field
3. `label` field
4. Default: `name`

## Scaffolding Without Infrastructure Changes

Use `--skip-infra` when a task must not change Bicep or other infrastructure:

```bash
npx swallowkit machine plan scaffold probe-item --skip-infra
npx swallowkit machine apply scaffold --plan <planId>
```

Nothing under `infra/` changes as part of this scaffold plan. The plan includes
an `infra-skipped` warning and a `nextActions` entry. A container migration
already registered by `create-model` remains in the project; if the model was
hand-written or skipped, preview
`swallowkit machine plan model-infrastructure probe-item` and apply the returned
plan with `swallowkit machine apply model --plan <planId>`. `verify project`
checks that each persistent model has a current, registered Cosmos container
migration (or a matching baseline-owned container); `machine plan provision`
blocks locally if that definition is missing or stale. This verifies local
infrastructure definitions only, not whether Azure has been provisioned.

## Per-User Data Warning

Generated CRUD does not scope documents to the authenticated principal. When a model looks per-user (for example `partitionKey = '/userId'`, or a `learnerId` / `ownerId` field) and authentication is not configured, `plan scaffold` reports `user-scoped-data-without-auth`. Add authentication with `plan auth`, restrict or remove generated write endpoints, and implement owner-scoped endpoints that take the owner id from the verified principal rather than the request body.

## Native Backend Schema Types (C# / Python)

C# and Python schema assets are derived from Zod through OpenAPI. Types come from the Zod definition, never from field names:

`z.record(...)` is currently unsupported for persistent models. Model analysis
fails closed with a structured `ZodRecord` diagnostic rather than dropping the
field or generating an incorrectly typed target model. `swallowkit dev` only
warns about such fields, unless `--mock-connectors` is used.

| Zod | OpenAPI | C# | Python |
| --- | --- | --- | --- |
| `z.string()` (including `createdAt` / `updatedAt`) | `string` | `string` | `StrictStr` |
| `z.iso.datetime()` / `z.string().datetime()` | `string`, `date-time` | `DateTime` | `datetime` |
| `z.iso.date()` | `string`, `date` | `DateOnly` | `date` |
| `z.number()` | `number`, `double` | `double` | `float \| int` |
| `z.number().int()` / `z.int()` | `integer`, `int64` | `long` | `StrictInt` |
| inline `z.object({...})` | named component | class `<Model><Field>` (e.g. `ProbeItemNested`) | class `<Model><Field>` |

`min`, `max`, `length`, `nonempty`, `regex`, `gt`/`gte`/`lt`/`lte`, `positive`/`nonnegative`, `int`, and array `min`/`max` are enforced by the C# `IValidatableObject.Validate` implementation and by Python field bounds and validators. Regexes use search semantics like Zod's `RegExp.test`. String formats (email, uuid, url), refinements, and transforms are not re-implemented natively; the BFF Zod schemas remain the authoritative validation. Generated C# models round-trip JSON with System.Text.Json: absent optional values stay absent and enums use their Zod values.

After upgrading SwallowKit, `inspect drift` may report `schema-drift` once for models whose constraints are now recorded. Plan and apply scaffold to regenerate.

## Foreign Key Relationships

SwallowKit detects foreign key relationships using a naming convention, but only for models that exist.

### Convention

A `string` field ending with `Id` is treated as a foreign key **only when the referenced model exists in `shared/models`**. For example, `userId` is a plain field unless `shared/models/user.ts` exists, so no lookup UI or `/api/user` request is generated for it.

Declare other relationships explicitly, or opt out of inference:

```typescript
export const references = { authorId: 'User', legacyId: false };
```

References to models that do not exist are ignored with a `reference-model-not-found` warning.

```typescript
// Field name: categoryId -> References: Category model
categoryId: z.string().min(1, "Category is required")
```

**Pattern:** `<ModelName>Id` → References `<ModelName>` model

### Example: Todo with Category Reference

```typescript
// shared/models/category.ts
import { z } from 'zod/v4';

export const category = z.object({
  id: z.string(),
  name: z.string().min(1, "Category name is required"),
  color: z.enum(["red", "blue", "green", "yellow", "purple"]).optional(),
});

export type Category = z.infer<typeof category>;

// shared/models/todo.ts
import { z } from 'zod/v4';

export const todo = z.object({
  id: z.string(),
  title: z.string().min(1, "Title is required"),
  categoryId: z.string().min(1, "Category is required"), // Foreign key
  completed: z.boolean().default(false),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
});

export type Todo = z.infer<typeof todo>;
```

### Generated Foreign Key UI

When a foreign key is detected, SwallowKit generates:

1. **Dropdown Select in Forms:**

```tsx
<select
  id="categoryId"
  name="categoryId"
  value={formData.categoryId}
  onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
  required
>
  <option value="">Select an option</option>
  {categoryOptions.map((option) => (
    <option key={option.id} value={option.id}>
      {option.name}
    </option>
  ))}
</select>
```

2. **Data Fetching with useEffect:**

```tsx
const [categoryOptions, setCategoryOptions] = useState<Array<{ id: string; name: string }>>([]);

useEffect(() => {
  fetch('/api/category')
    .then(res => res.json())
    .then((data: any[]) => {
      const options = data.map(item => ({
        id: item.id,
        name: item.name || item.title || item.id
      }));
      setCategoryOptions(options);
    })
    .catch(err => console.error('Failed to fetch categorys:', err));
}, []);
```

<!-- 画像: Todoフォームのスクリーンショット。categoryIdフィールドがドロップダウンになっており、作成済みのCategoryが選択肢として表示されている様子 -->

3. **Display Names in List Views:**

Instead of showing raw IDs like `"abc123"`, the list view shows the referenced item's name:

| title | Category | completed |
|-------|----------|-----------|
| Buy groceries | Shopping | ☐ |
| Fix bug | Work | ☑ |

<!-- 画像: Todo一覧画面のスクリーンショット。categoryIdカラムに「Category」というヘッダーがあり、値として実際のカテゴリー名（例: "Work", "Shopping"）が表示されている様子 -->

4. **Display Names in Detail Views:**

```tsx
<dt>Category</dt>
<dd>{categoryMap[todo.categoryId] || todo.categoryId}</dd>
```

Shows "Work" instead of the category ID.

<!-- 画像: Todo詳細画面のスクリーンショット。Categoryフィールドに実際のカテゴリー名が表示されている様子 -->

### ToString Convention

For foreign key display, SwallowKit uses the following priority to determine the display string:

1. `item.name` (if exists)
2. `item.title` (if exists)
3. `item.id` (fallback)

This means your referenced models should have either a `name` or `title` field for better UX.

## Generated Code Examples

These excerpts show Next.js list and form behavior. Replace `@my-app/shared` with the `name` in your actual `shared/package.json`. React uses the same presentation logic with React Router navigation.

### List Page (page.tsx)

```tsx
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Todo } from '@my-app/shared';

export default function TodoListPage() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryMap, setCategoryMap] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch('/api/todo')
      .then((res) => {
        if (!res.ok) throw new Error('Failed to fetch todos');
        return res.json();
      })
      .then((data) => {
        setTodos(data);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });

    // Fetch foreign key reference data
    fetch('/api/category')
      .then(res => res.json())
      .then((data: any[]) => {
        const map: Record<string, string> = {};
        data.forEach(item => {
          map[item.id] = item.name || item.title || item.id;
        });
        setCategoryMap(map);
      })
      .catch(err => console.error('Failed to fetch categorys:', err));
  }, []);

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this item?')) return;

    try {
      const res = await fetch(`/api/todo/${id}`, {
        method: 'DELETE',
      });

      if (!res.ok) throw new Error('Failed to delete todo');

      setTodos(todos.filter((item) => item.id !== id));
    } catch (err: any) {
      alert(`Error: ${err.message}`);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg text-gray-900 dark:text-gray-100">Loading...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-red-600 dark:text-red-400">Error: {error}</div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">Todo</h1>
        <Link
          href="/todo/new"
          className="bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white px-4 py-2 rounded"
        >
          Create New
        </Link>
      </div>

      {todos.length === 0 ? (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          No todos found. Create your first one!
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-900">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  title
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Category
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  completed
                </th>
                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
              {todos.map((item) => (
                <tr key={item.id} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {String(item.title)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {categoryMap[item.categoryId] || item.categoryId}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {String(item.completed)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                    <Link
                      href={`/todo/${item.id}`}
                      className="text-blue-600 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 mr-4"
                    >
                      View
                    </Link>
                    <Link
                      href={`/todo/${item.id}/edit`}
                      className="text-green-600 dark:text-green-400 hover:text-green-900 dark:hover:text-green-300 mr-4"
                    >
                      Edit
                    </Link>
                    <button
                      onClick={() => handleDelete(item.id)}
                      className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
```

### Form Component (TodoForm.tsx)

```tsx
'use client';

import { useState, FormEvent, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { todo } from '@my-app/shared';
import { z } from 'zod/v4';

interface TodoFormProps {
  initialData?: any;
  isEdit?: boolean;
}

export default function TodoForm({ initialData, isEdit = false }: TodoFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [categoryOptions, setCategoryOptions] = useState<Array<{ id: string; name: string }>>([]);

  const [formData, setFormData] = useState({
    title: initialData?.title || '',
    categoryId: initialData?.categoryId || '',
    completed: initialData?.completed || false,
    priority: initialData?.priority || 'medium',
  });

  useEffect(() => {
    fetch('/api/category')
      .then(res => res.json())
      .then((data: any[]) => {
        const options = data.map(item => ({
          id: item.id,
          name: item.name || item.title || item.id
        }));
        setCategoryOptions(options);
      })
      .catch(err => console.error('Failed to fetch categorys:', err));
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrors({});

    try {
      // Validate with Zod
      const submitData = { ...formData };
      todo.omit({ id: true }).parse(submitData);

      const url = isEdit ? `/api/todo/${initialData.id}` : '/api/todo';
      const method = isEdit ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submitData),
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || 'Failed to save');
      }

      router.push('/todo');
      router.refresh();
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        const fieldErrors: Record<string, string> = {};
        err.issues.forEach((error) => {
          if (error.path) {
            fieldErrors[String(error.path[0])] = error.message;
          }
        });
        setErrors(fieldErrors);
      } else {
        alert(`Error: ${err.message}`);
      }
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div>
        <label htmlFor="title" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          title *
        </label>
        <input
          type="text"
          id="title"
          name="title"
          value={formData.title}
          onChange={(e) => setFormData({ ...formData, title: e.target.value })}
          className="mt-1 block w-full rounded-md border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-sm focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          required
        />
        {errors.title && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.title}</p>
        )}
      </div>

      <div>
        <label htmlFor="categoryId" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          Category *
        </label>
        <select
          id="categoryId"
          name="categoryId"
          value={formData.categoryId}
          onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
          className="mt-1 block w-full rounded-md border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-sm focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          required
        >
          <option value="">Select an option</option>
          {categoryOptions.map((option) => (
            <option key={option.id} value={option.id}>{option.name}</option>
          ))}
        </select>
        {errors.categoryId && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.categoryId}</p>
        )}
      </div>

      <div className="flex items-center">
        <input
          type="checkbox"
          id="completed"
          name="completed"
          checked={formData.completed}
          onChange={(e) => setFormData({ ...formData, completed: e.target.checked })}
          className="h-4 w-4 text-blue-600 dark:text-blue-400 focus:ring-blue-500 dark:focus:ring-blue-400 border-gray-300 dark:border-gray-600 rounded"
        />
        <label htmlFor="completed" className="ml-2 block text-sm text-gray-700 dark:text-gray-300">
          completed
        </label>
        {errors.completed && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.completed}</p>
        )}
      </div>

      <div>
        <label htmlFor="priority" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          priority
        </label>
        <select
          id="priority"
          name="priority"
          value={formData.priority}
          onChange={(e) => setFormData({ ...formData, priority: e.target.value })}
          className="mt-1 block w-full rounded-md border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-sm focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
        >
          <option value="">Select an option</option>
          <option value="low">low</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
        </select>
        {errors.priority && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.priority}</p>
        )}
      </div>

      <div className="flex gap-4">
        <button
          type="submit"
          disabled={loading}
          className="bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white px-6 py-2 rounded disabled:opacity-50"
        >
          {loading ? 'Saving...' : isEdit ? 'Update' : 'Create'}
        </button>
        <button
          type="button"
          onClick={() => router.back()}
          className="bg-gray-600 hover:bg-gray-700 dark:bg-gray-500 dark:hover:bg-gray-600 text-white px-6 py-2 rounded"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
```

## Best Practices

### 1. Model Naming Conventions

- Schema names: `camelCase` (no suffix): `product`, `category`, `todo`
- Type names: `PascalCase` (no suffix): `Product`, `Category`, `Todo`
- Class names: `PascalCase`: `Product`, `Category`, `Todo`
- Export the schema and type:
  ```typescript
  export const product = z.object({...});
  export type Product = z.infer<typeof product>;
  ```

### 2. Foreign Key Naming

- Always end foreign key fields with `Id`: `categoryId`, `userId`, `orderId`
- Use `z.string()` type for foreign keys (Cosmos DB uses string IDs)
- Add validation messages:
  ```typescript
  categoryId: z.string().min(1, "Category is required")
  ```

### 3. Display String Fields

- Include either `name` or `title` field in your models for better foreign key display
- Example:
  ```typescript
  export const category = z.object({
    id: z.string(),
    name: z.string().min(1, "Name is required"), // Used for display
    // ...other fields
  });
  
  export type Category = z.infer<typeof category>;
  ```

### 4. Optional vs Required Fields

- Use `.optional()` for fields that can be empty
- Add `.default()` for fields with default values
- Provide helpful validation messages:
  ```typescript
  name: z.string().min(1, "Name is required"),
  description: z.string().optional(),
  isActive: z.boolean().default(true),
  ```

### 5. Enum Values

- Use meaningful enum values that can be displayed directly:
  ```typescript
  // Good
  priority: z.enum(["low", "medium", "high"])
  
  // Better with display-friendly values
  status: z.enum(["pending", "in_progress", "completed", "cancelled"])
  ```

## Troubleshooting

### Schema Parsing Errors

If you see "Failed to parse model file", ensure:
- Your file has a valid export of a Zod object schema
- You're using `z.object()` as the root schema

### Foreign Key Not Detected

Check that:
- Field name ends with `Id` (case-sensitive), or the field is declared in `references`
- Field type is `z.string()`
- The referenced model file exists in `shared/models` and has been scaffolded

### Missing Display Names

If foreign keys show IDs instead of names:
- Ensure referenced model has a `name` or `title` field
- Check that the referenced model has been scaffolded
- Verify API endpoint `/api/<model>` returns data

## Generated CRUD handlers

Current Scaffold output contains explicit per-model Functions handlers and BFF routes. It does not generate a shared `crud-factory.ts`.
Next.js BFF routes share input/response validation and backend communication through `lib/api/call-function.ts`; React managed BFF routes use `bff/src/lib/call-function.ts`.
Keep business logic and data access in `functions/`. Edit models or configuration and regenerate through plan/apply. If you edit a managed file directly, review the conflict in the regeneration plan.

## Connector Models

In addition to Cosmos DB models, SwallowKit supports **connector models** that integrate with external data sources such as relational databases (MySQL, PostgreSQL, SQL Server) and REST APIs.

Connector models use the same `scaffold` command and produce the same BFF routes and UI components. The key differences are in the generated Azure Functions code and the model metadata.

### How it works

1. Register a connector in `swallowkit.config.js` using `add-connector`
2. Create a model with `create-model --connector <name>`
3. The model exports a `connectorConfig` object describing the data source mapping
4. `scaffold` detects connector metadata and generates appropriate Functions code

### What changes with connector models

| Aspect | Standard Model (Cosmos DB) | Connector Model |
|--------|---------------------------|-----------------|
| Functions code | Cosmos DB bindings | SQL queries (RDB) or HTTP client (API) |
| Functions location | `functions/src/` (TS) | `functions/Connectors/` (C#) or same dir (TS/Python) |
| BFF routes | Standard `callFunction()` | Identical — transparent |
| UI components | Full CRUD | Same, respecting `operations` |
| Cosmos Bicep | Generated | Skipped |
| Operations | All CRUD | Configurable (e.g., read-only) |

### Read-only models

If a connector model's `operations` only includes `getAll` and/or `getById`, scaffold generates only GET endpoints. POST, PUT, and DELETE handlers are omitted.

### Local development

Use `swallowkit dev --mock-connectors` to start a mock proxy server that serves Zod-generated fake data for connector models. No real database or API connection is needed during development. See the [Connector Guide](./connector-guide.md) for details.

## Authentication Integration

When authentication is set up via `swallowkit add-auth`, you can add role-based access control to your scaffold-generated Functions by exporting an `authPolicy` from your model:

```typescript
// shared/models/estimate.ts
import { z } from 'zod/v4';

export const estimate = z.object({
  id: z.string(),
  title: z.string().min(1),
  amount: z.number(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type Estimate = z.infer<typeof estimate>;
export const displayName = 'Estimate';

// Role-based access control
export const authPolicy = { roles: ['admin', 'estimator'] };

// Or differentiate read vs write permissions
// export const authPolicy = { read: ['admin', 'estimator'], write: ['admin'] };
```

When `scaffold` detects `authPolicy`, it automatically injects authentication checks and role guards into the generated Functions handlers.

Authentication must be configured first with `plan auth` / `apply auth` (or `add-auth`). An explicit `authPolicy` without authentication blocks plan/apply/scaffold with `auth-policy-without-auth` before file writes. An empty `{}` retains the existing meaning of no explicit policy; it does not enable authentication. Follow `nextActions`, then re-plan; declared guards are never silently dropped. Scaffold also appends missing exports to `shared/index.ts` for manually authored models, preserving existing content. Manual exports are allowed; there are no managed markers.

If `auth.authorization.defaultPolicy` is set to `'authenticated'` in `swallowkit.config.js`, all scaffolded Functions require authentication by default — even without an explicit `authPolicy` export.

> 💡 See the **[Authentication Guide](./auth-guide.md)** for full setup instructions and configuration details.

### Partition Key Configuration

By default, all Cosmos DB containers use `/id` as the partition key. To use a custom partition key, export it from your model file:

```typescript
// shared/models/order.ts
import { z } from 'zod/v4';

export const Order = z.object({
  id: z.string(),
  customerId: z.string(),
  product: z.string(),
  amount: z.number(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Order = z.infer<typeof Order>;

export const partitionKey = '/customerId';
```

The partition key field **must** exist in the Zod schema. When `scaffold` detects a custom `partitionKey`:

- **Bicep templates** use the specified partition key path instead of `/id`
- **TypeScript Functions** switch from Cosmos DB input bindings to SDK direct calls for read/update/delete operations
- **C# Functions** use query-based document lookups instead of point reads
- **Python Functions** use cross-partition queries for document retrieval
- **Update endpoints** (TypeScript, C#, Python) replace the item in its existing partition and return `400` when the request body changes the partition key value. Cosmos DB partition key values are immutable; to change one, delete the item and create it again (two separate, non-atomic operations)
- **`dev` command** creates Cosmos DB containers with the correct partition key path
- **`dev-seeds` command** recreates containers with the correct partition key path

If `partitionKey` is not exported, the default `/id` is used — **existing projects work without any changes**.

## Nested contracts and reference URLs

Inline objects and local `z.object()` constants preserve the same hierarchy, including imported
schemas, optional/nullable objects, and object arrays. Embedded fields stay under their parent;
they do not become root fields or separate entity selectors. Forms edit embedded objects as JSON.
OpenAPI and the generated C#/Python classes retain the child fields. Imports select the named
export, so a contracts file may contain several schemas with names different from its filename.

Reference selectors use the same API route resolver as the BFF and all three backend generators.
For example, `GrammarTopic` uses `/api/grammarTopic`; its UI page remains `/grammar-topic`.
Existing API URLs and the referenced model's authorization policy are preserved.

To regenerate an existing project, plan and apply the referenced model first, then the referencing
model. Review each plan through the normal ownership/conflict workflow. Regeneration updates
affected managed forms, OpenAPI documents and native model files, and may add classes for embedded
objects. Unchanged routes remain unchanged; generated-once files and user edits retain their
existing protection. An imported contracts file is still a plan input: changing it requires a new plan.

After regeneration, the local-constant workaround can be kept or replaced with the equivalent
inline object. A `/api/grammar-topic` to `/api/grammarTopic` application rewrite can be removed once
the regenerated form is in use and no other client depends on that alias. Old unused native files
are not automatically deleted by this fix. No generated files need hand editing.

## Next Steps

- Learn about [Connector Guide](./connector-guide.md) - Integrate external data sources with the same Zod workflow
- Learn about [Authentication Guide](./auth-guide.md) - Add authentication and role-based access control
- Learn about [Zod Schema Sharing](./zod-schema-sharing-guide.md) - Understand the concepts behind type-safe schema sharing
- Read the [Deployment Guide](./deployment-guide.md) - Deploy your application to Azure
- Explore the [CLI Reference](./cli-reference.md) - Learn about all available commands
- Explore Azure Functions configuration in `functions/local.settings.json`
- Configure Cosmos DB connection for production deployment
- Customize generated UI components for your brand
- Return to the [README](https://github.com/himanago/swallowkit#readme) for more SwallowKit features


## Integrate CRUD into application layouts and themes

Add the optional `ui` property to `swallowkit.config.js` or its JSON equivalent. Model keys are PascalCase schema model names. No new init flags are required. Unconfigured projects retain existing generated output and navigation. Next.js App Router routes inherit the existing `app/owner/layout.tsx` in this example. BFF `/api/editorialBrief`, Functions, Cosmos, authentication and shared Zod contracts remain independent of the UI path.

```js
ui: {
  models: {
    EditorialBrief: {
      basePath: '/owner/editorial-brief',
      classNames: { heading: 'editor-heading', input: 'editor-input', link: 'editor-link' },
      navigation: {
        listBack: '/owner', detailBack: '/owner/editorial-brief',
        createCancel: '/owner/editorial-brief', createSuccess: '/owner/editorial-brief',
        editCancel: '/owner/editorial-brief/{id}', editSuccess: '/owner/editorial-brief/{id}',
      },
    },
  },
}
```

`basePath` is an absolute static path without a trailing slash, dynamic/group/private segments, query, fragment, or overlapping model routes. Reserved API/auth/framework paths are rejected. `navigation` supports the six keys above. Targets are same-origin paths; `{id}` is supported only for `detailBack`, `editCancel`, and `editSuccess`, and is encoded as one URL segment. Defaults: list back to `/`; other targets to the model list. Delete updates the list row or returns from detail to list.

`classNames` replaces generated utility classes with application-owned CSS classes. Slots: `container`, `heading`, `panel`, `table`, `tableHead`, `row`, `headerCell`, `cell`, `label`, `input`, `button`, `link`, `error`, `text`, `form`. Unspecified slots become empty when `classNames` is supplied. Button-shaped links use `link`. Delete confirmation retains browser styling; themed server errors render inline. Load CSS from an application-owned layout/global entry; generated CRUD still owns validation, submission, delete confirmation and authorization.

For an **existing model**, edit the configuration and run:

```bash
swallowkit plan scaffold editorial-brief
swallowkit apply scaffold --plan <planId>
# Only after reviewing conflicts:
swallowkit apply scaffold --plan <planId> --approve
```

Plan shows new files and old UI deletions, warnings, conflicts and `requiresApproval`. Only exact legacy CRUD files and recorded model artifacts are removed; parent layouts and other application files stay application-owned. Modified/untracked sources or destinations require approval. Plan fingerprints include configuration and the artifact ledger. Old URLs return 404; add application-owned `next.config.ts` redirects for the exact old root and `/:path*` descendants if compatibility is needed. SWA protection must cover exact roots and slash-delimited descendants on both old/new paths, with specific child rules before broad wildcard rules; avoid `/root*`. Pure SWA auth adds protection without replacing existing specific restrictions; other providers retain generated UI/BFF/backend authorization. Check signed-out, wrong-role and allowed-role behavior when deploying.

React supports the same settings; generated routes move under `src/pages/` and the route loader discovers them. To inherit an existing React owner shell, compose generated routes beneath an application-owned React Router layout with `<Outlet />`, avoiding duplicate automatic registration. Next.js layouts are specific to App Router. No changes to dev ports, infrastructure, CI/CD, connectors or init defaults are needed for presentation settings.

The repository's `examples/crud-ui-integration` contains an owner layout, CSS, model, full configuration and a four-screen acceptance checklist. `swallowkit machine inspect capabilities` exposes the exact configuration and migration commands.

## Replace the text of generated CRUD pages

Create `lib/crud-messages.ts` to replace the text of generated pages. The file belongs to your application, and scaffold never writes to it. Without it, generated pages are unchanged.

```ts
// lib/crud-messages.ts
import type { Article } from '@my-app/shared';
import { defineCrudMessages } from './crud-messages-runtime';

export const crudMessages = defineCrudMessages<{ Article: Article }>({
  common: {
    createNew: '新規作成',
    delete: '削除',
    empty: '{name}はまだありません。',
    confirmDelete: 'この項目を削除しますか？',
    error: 'エラー: {message}',
  },
  models: {
    Article: {
      name: '記事',
      fields: {
        sourceUrls: { label: '参照元 URL', description: '根拠にしたページ', placeholder: 'https://example.com' },
        status: { label: '状態', options: { draft: '下書き', published: '公開' } },
      },
    },
  },
});
```

Then run `plan scaffold` and `apply scaffold` for each model. The first apply generates `lib/crud-messages-runtime.ts` (types, defaults, and lookup), so the import above resolves only after that. Later text changes need no regeneration.

- **Lookup order**: model text, then `common`, then the built-in text. `{name}` is the model's `name`, and `{message}` in `error` is the error detail.
- **Fields**: `label`, `description`, `placeholder`, `invalid` (replaces every validation message of the field), and `options` (display names of enum values). Stored values do not change. Field names and enum values are type-checked against the shared Zod type.
- **Operations and states**: buttons, headings, empty, loading, delete confirmation, and errors. The `CrudTextKey` type lists every key. The same text is used for `aria-label`.
- **Missing text**: `plan scaffold` lists it as `ui-messages-missing`. It covers displayed text, field labels, and enum names; `description`, `placeholder`, and `invalid` are optional. Entries built from imports or function calls cannot be read and are not reported.
- **Not covered**: error messages returned by the BFF or Functions are shown as they are, inside `error`.

If you delete the dictionary, run scaffold again for every model that uses it.

## Models without standard CRUD

Declare `scaffold = false` in a model that is used only by your own API:

```ts
export const scaffold = false;
```

- `verify project` no longer reports `missing-bff-route` or `missing-functions-artifact` for it, and `inspect routes` omits it.
- The Cosmos DB container and its migration are still required and created as before. For a hand-written model, use `swallowkit migrations add-model <model>`.
- Running scaffold for the model stops with `model-scaffold-disabled` and writes nothing.
- `dev --mock-connectors` does not mock its routes.
- Files generated earlier are not deleted. Remove them yourself if you no longer need them; `inspect drift` still reports recorded files that are missing.
- If another model references it, `plan scaffold` warns with `reference-model-without-crud`, because generated pages load the choices from `/api/<model>`.

After adding the declaration, `verify project` may report `manifest-out-of-date`. Follow its suggested command to update the project metadata.
