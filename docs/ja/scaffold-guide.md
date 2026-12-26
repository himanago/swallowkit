# Scaffold ガイド

同じ scaffold / plan / apply コマンドで React にも対応します。
マネージド BFF は `bff/src/{model}/index.ts` と `bff/{model}/function.json`、
React Router のページは `src/pages/{model}/` に生成します。
バックエンドとスキーマは従来と同じです。[React ガイド](./react-guide.md)も参照してください。
以下の `app/` パスは Next.js の例です。

Zod スキーマから、一覧・詳細・作成・更新・削除（CRUD）の画面と API を生成します。バックエンドは独立 Azure Functions、BFF は Next.js API ルートまたは SWA マネージド Functions、保存先のインフラは Bicep マイグレーションとして生成します。

C# または Python バックエンドでは、OpenAPI ドキュメントの出力とネイティブスキーマ資産の生成も行います。

スキーマ設計の考え方については[基本概念](/ja/concepts)を参照してください。

## クイックスタート

### 1. モデルの雛形を作成

`create-model` コマンドで、`id`、`createdAt`、`updatedAt` を含むモデルの雛形と
Cosmos コンテナー用マイグレーションを登録します。Azure リソースのデプロイや CRUD 生成は行いません：

::: code-group
```bash [npm]
npx swallowkit create-model product
```
```bash [pnpm]
pnpm exec swallowkit create-model product
```
:::

これにより `shared/models/product.ts` が生成されます：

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

**複数のモデルを一度に作成**することもできます。

::: code-group
```bash [npm]
npx swallowkit create-model user post comment
```
```bash [pnpm]
pnpm exec swallowkit create-model user post comment
```
:::

### 2. モデルをカスタマイズ

生成されたファイルを編集して、必要なフィールドを追加します。

```typescript
// shared/models/product.ts
import { z } from 'zod/v4';

export const product = z.object({
  id: z.string(),
  name: z.string().min(1, "商品名は必須です"),
  price: z.number().min(0, "価格は正の値である必要があります"),
  category: z.enum(["electronics", "clothing", "books", "other"]),
  isActive: z.boolean().default(true),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type Product = z.infer<typeof product>;
```

永続化するモデルには、必須の `id: z.string()` を定義してください。`createdAt` と `updatedAt` は、必要な場合に `optional()` で追加します。

#### SwallowKit 管理フィールドの仕様

標準フォームは `id`、`createdAt`、`updatedAt` を入力項目に含めず、BFF はリクエストの検証時にこれらを除外します。
作成時はバックエンドが ID と作成・更新日時を設定します。更新時は URL の ID を使い、既存の作成日時を保持して更新日時を変更します。
独立 Functions を BFF 経由でなく直接呼ぶ場合は、使用する言語の生成ハンドラーも確認してください。たとえば TypeScript の作成ハンドラーは、本文に ID があればその値を使用します。

### 3. Scaffold コマンドを実行

::: code-group
```bash [npm]
npx swallowkit scaffold shared/models/product.ts
```
```bash [pnpm]
pnpm exec swallowkit scaffold shared/models/product.ts
```
:::

### 4. 生成されるファイル

scaffold コマンドは以下のファイルを生成します。

**Azure Functions（バックエンド）:**
- TypeScript バックエンド: `functions/src/product.ts` - CRUD Azure Functions
- C# バックエンド: `functions/Crud/ProductCrudFunctions.cs` - CRUD スターターハンドラー
- Python バックエンド: `functions/blueprints/product.py` - CRUD スターターブループリント

**Next.js BFF API Routes:**
- `app/api/product/route.ts` - GET（一覧）と POST（作成）エンドポイント
- `app/api/product/[id]/route.ts` - GET、PUT、DELETE エンドポイント（単一アイテム）

**UI コンポーネント:**
- `app/product/page.tsx` - テーブルビューの一覧ページ
- `app/product/[id]/page.tsx` - 詳細ページ
- `app/product/new/page.tsx` - 新規作成ページ
- `app/product/[id]/edit/page.tsx` - 編集ページ
- `app/product/_components/ProductForm.tsx` - 再利用可能なフォームコンポーネント

**設定:**
- `lib/scaffold-config.ts` - ナビゲーションメニュー設定

**インフラストラクチャ（Cosmos DB）:**
- `infra/migrations/<version>-create-product-container/main.bicep` - モデルスキーマから生成される Cosmos DB コンテナ定義

**C#/Python バックエンド向け OpenAPI 出力:**
- `functions/openapi/product.openapi.json` - Zod モデルグラフから出力された OpenAPI
- `functions/generated/csharp-models/` または `functions/generated/python-models/` - ネイティブ生成されたバックエンド用スキーマ資産

### バックエンド言語ごとの動作

- `typescript`: 生成された Functions ハンドラーは共有 Zod パッケージを直接 import します。
- `csharp` / `python`: フロントエンドと BFF は引き続き `shared/models/` の Zod を使い、OpenAPI とネイティブ型を生成します。C# CRUD は生成型で入力を検証します。Python CRUD は辞書を処理し、生成した Pydantic 型による検証は自動では呼び出しません。BFF は両方で Zod を使って検証します。
- スキーマを変更したら、`functions/openapi/` と `functions/generated/` を同期させるために `swallowkit scaffold shared/models/<name>.ts` を再実行してください。

### 4. アプリケーションにアクセス

開発サーバーを起動します。

::: code-group
```bash [npm]
npx swallowkit dev
```
```bash [pnpm]
pnpm exec swallowkit dev
```
:::

Next.js は http://localhost:3000、React は SWA CLI の http://localhost:4280 を開いて確認します。SWA 認証を使う Next.js も SWA CLI のポートからアクセスしてください。

Cosmos DB Emulator をデバッグ用の決まったデータで起動したい場合は、シード環境を生成して `dev` に渡します。

::: code-group
```bash [npm]
npx swallowkit create-dev-seeds local
# dev-seeds/local/*.json を編集
npx swallowkit dev --seed-env local
```
```bash [pnpm]
pnpm exec swallowkit create-dev-seeds local
# dev-seeds/local/*.json を編集
pnpm exec swallowkit dev --seed-env local
```
:::

SwallowKit は `{schema}.json` を対応する Cosmos コンテナへマッピングし、Azure Functions を起動する前にそのコンテナのローカル Emulator データを置き換えます。

<!-- 画像: ホームページのスクリーンショット。scaffold-config.tsに登録されたモデル（Product, Category, Todoなど）がカード形式で表示されている様子 -->

## 型に応じた UI 生成

SwallowKit はZod スキーマの型に基づいて適切な UI コントロールを自動生成します。

### サポートされているフィールドタイプ

| Zod 型 | 生成される UI | 例 |
|----------|-------------|---------|
| `z.string()` | テキスト入力 | `<input type="text">` |
| `z.number()` | 数値入力 | `<input type="number">` |
| `z.boolean()` | チェックボックス | `<input type="checkbox">` |
| `z.string()`（日付形式） | テキスト入力 | `<input type="text">` (ISO 文字列) |
| `z.enum()` | セレクトドロップダウン | `<select>` とオプション |
| `z.array()` | カンマ区切りテキスト入力 | タグ: "tag1, tag2, tag3" |
| 外部キー | 関連データのドロップダウン | 下記参照 |
| ネストスキーマ（単一） | セレクトドロップダウン | `category: category` |
| ネストスキーマ（配列） | マルチセレクト | `tags: z.array(tag)` |

### Boolean フィールド

```typescript
isActive: z.boolean().default(true)
```

チェックボックスが生成されます：

```tsx
<input
  type="checkbox"
  checked={formData.isActive}
  onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
/>
```

### Enum フィールド

```typescript
category: z.enum(["electronics", "clothing", "books", "other"])
```

ドロップダウンが生成されます：

```tsx
<select value={formData.category} onChange={...}>
  <option value="">選択してください</option>
  <option value="electronics">electronics</option>
  <option value="clothing">clothing</option>
  <option value="books">books</option>
  <option value="other">other</option>
</select>
```

### 配列フィールド

```typescript
tags: z.array(z.string()).optional()
```

カンマ区切り入力が生成されます：

```tsx
<input
  type="text"
  placeholder="例: item1, item2, item3"
  value={formData.tags}
  onChange={...}
/>
```

### オプショナルフィールド

`.optional()` でマークされたフィールドはフォームで必須ではなく、それ以外は `required` 属性が付きます。

## ネストスキーマ参照

SwallowKit は他のスキーマを直接参照するフィールドを自動検出し、適切な UI を生成します。`categoryId: z.string()` のような外部キーパターンとは異なり、Zod スキーマオブジェクトを直接埋め込むパターンに対応しています。

> **推奨**: 親子関係を表現する場合は、ID による外部キー参照ではなく、ネスト型のスキーマ参照を使用してください。ネストにより型安全性が保たれ、関連データがドキュメント内にまとまるため、Cosmos DB のドキュメントモデルに自然に適合します。

### 検出されるパターン

```typescript
import { category } from './category';
import { tag } from './tag';

export const product = z.object({
  id: z.string(),
  name: z.string().min(1),
  // 単一オブジェクト参照（セレクトボックスが生成される）
  category: category.optional(),
  // 配列参照（マルチセレクトが生成される）
  tags: z.array(tag).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
```

### 生成される UI

#### 単一オブジェクト参照

`category: category.optional()` のようなフィールドは、セレクトボックスとして生成されます：

```tsx
<select
  id="category"
  value={formData.categoryId}
  onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
>
  <option value="">選択してください</option>
  {categoryOptions.map((option) => (
    <option key={option.id} value={option.id}>{option.name}</option>
  ))}
</select>
```

フォーム送信時に、選択された ID はオブジェクトに自動変換されます。

#### 配列参照

`tags: z.array(tag)` のようなフィールドは、マルチセレクトとして生成されます：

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

#### 一覧・詳細での表示

- **単一参照**: `item.category?.name || '-'` として表示名をレンダリング
- **配列参照**: `item.tags.map(ref => ref.name).join(', ')` としてカンマ区切りで表示

### 表示フィールドの自動検出

SwallowKit は参照先スキーマのファイルを自動的に読み取り、表示用フィールドを以下の優先順位で検出します。

1. `name` フィールド
2. `title` フィールド
3. `label` フィールド
4. デフォルト: `name`

## インフラを変更せずに scaffold する

Bicep などのインフラを変更できないタスクでは `--skip-infra` を使います。

```bash
npx swallowkit machine plan scaffold probe-item --skip-infra
npx swallowkit machine apply scaffold --plan <planId>
```

この scaffold plan では `infra/` 配下を変更しません。plan には `infra-skipped` の警告と `nextActions` が含まれます。`create-model` で登録済みのコンテナーマイグレーションはプロジェクト内に残ります。手書きまたはスキップされたモデルでは `swallowkit machine plan model-infrastructure probe-item` で変更予定を確認し、返された plan を `swallowkit machine apply model --plan <planId>` で適用してください。`verify project` は各永続モデルに現在の Cosmos コンテナーマイグレーション（または一致する初期インフラ管理コンテナー）が登録されているかを確認し、不足・不一致があれば `machine plan provision` はローカルで停止します。これはローカルのインフラ定義の検証であり、Azure へのプロビジョニング済みであることは証明しません。

## ユーザー単位のデータに関する警告

生成 CRUD は、データを認証ユーザーの範囲に絞り込みません。モデルがユーザー単位に見える場合（例：`partitionKey = '/userId'`、`learnerId` や `ownerId` フィールド）に認証が未設定だと、`plan scaffold` は `user-scoped-data-without-auth` を報告します。`plan auth` で認証を追加し、生成された書き込み API を制限または削除したうえで、所有者 ID をリクエスト本文ではなく検証済みのプリンシパルから取得する API を実装してください。

## ネイティブバックエンドのスキーマ型（C# / Python）

C# と Python のスキーマ資産は、Zod から OpenAPI を経由して生成します。型はフィールド名ではなく Zod の定義で決まります。

`z.record(...)` は現在、永続化モデルではサポートされません。フィールドを削除したり誤った型のモデルを生成したりせず、構造化された `ZodRecord` 診断でモデル解析を失敗させます。`swallowkit dev` では、`--mock-connectors` を使う場合を除き、警告だけを表示します。

| Zod | OpenAPI | C# | Python |
| --- | --- | --- | --- |
| `z.string()`（`createdAt` / `updatedAt` を含む） | `string` | `string` | `StrictStr` |
| `z.iso.datetime()` / `z.string().datetime()` | `string`、`date-time` | `DateTime` | `datetime` |
| `z.iso.date()` | `string`、`date` | `DateOnly` | `date` |
| `z.number()` | `number`、`double` | `double` | `float \| int` |
| `z.number().int()` / `z.int()` | `integer`、`int64` | `long` | `StrictInt` |
| インラインの `z.object({...})` | 名前付きコンポーネント | クラス `<Model><Field>`（例：`ProbeItemNested`） | クラス `<Model><Field>` |

`min`、`max`、`length`、`nonempty`、`regex`、`gt`/`gte`/`lt`/`lte`、`positive`/`nonnegative`、`int`、配列の `min`/`max` は、C# の `IValidatableObject.Validate` と Python のフィールド制約・バリデーターで検証します。正規表現は Zod の `RegExp.test` と同じく部分一致で判定します。文字列形式（email、uuid、url）、refine、transform はネイティブ側で再実装しません。BFF の Zod スキーマが最終的な検証を担います。生成した C# モデルは System.Text.Json で JSON を往復でき、省略された任意項目は省略されたまま、enum は Zod の値のまま出力します。

SwallowKit の更新後、制約を記録するようになったモデルについて `inspect drift` が一度だけ `schema-drift` を報告することがあります。plan / apply scaffold で再生成してください。

## 外部キーリレーションシップ

SwallowKit は命名規約から外部キーリレーションシップを検出します。ただし、参照先のモデルが存在する場合に限ります。

### 規約

`Id` で終わる `string` 型のフィールドは、**参照先のモデルが `shared/models` に存在する場合だけ**外部キーとして扱われます。たとえば `shared/models/user.ts` がなければ `userId` は通常のフィールドとなり、ルックアップ UI や `/api/user` へのリクエストは生成されません。

それ以外の関係は明示的に宣言できます。推測を無効にすることもできます。

```typescript
export const references = { authorId: 'User', legacyId: false };
```

存在しないモデルへの参照は無視され、`reference-model-not-found` 警告が出ます。

```typescript
// フィールド名: categoryId -> 参照先: Category モデル
categoryId: z.string().min(1, "カテゴリは必須です")
```

**パターン:** `<モデル名>Id` → `<モデル名>` モデルを参照

### 例: Category 参照を持つ Todo

```typescript
// shared/models/category.ts
import { z } from 'zod/v4';

export const category = z.object({
  id: z.string(),
  name: z.string().min(1, "カテゴリ名は必須です"),
  color: z.enum(["red", "blue", "green", "yellow", "purple"]).optional(),
});

export type Category = z.infer<typeof category>;

// shared/models/todo.ts
import { z } from 'zod/v4';

export const todo = z.object({
  id: z.string(),
  title: z.string().min(1, "タイトルは必須です"),
  categoryId: z.string().min(1, "カテゴリは必須です"), // 外部キー
  completed: z.boolean().default(false),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
});

export type Todo = z.infer<typeof todo>;
```

### 生成される外部キー UI

外部キーが検出されると、SwallowKit は以下を生成します。

1. **フォーム内のドロップダウンセレクト:**

```tsx
<select
  id="categoryId"
  name="categoryId"
  value={formData.categoryId}
  onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
  required
>
  <option value="">選択してください</option>
  {categoryOptions.map((option) => (
    <option key={option.id} value={option.id}>
      {option.name}
    </option>
  ))}
</select>
```

2. **useEffect でのデータ取得:**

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

3. **一覧ビューでの表示名:**

`"abc123"` のような生の ID を表示する代わりに、一覧ビューでは参照先アイテムの名前を表示します。

| title | Category | completed |
|-------|----------|-----------|
| 買い物リスト | ショッピング | ☐ |
| バグ修正 | 仕事 | ☑ |

<!-- 画像: Todo一覧画面のスクリーンショット。categoryIdカラムに「Category」というヘッダーがあり、値として実際のカテゴリー名（例: "仕事", "ショッピング"）が表示されている様子 -->

4. **詳細ビューでの表示名:**

```tsx
<dt>Category</dt>
<dd>{categoryMap[todo.categoryId] || todo.categoryId}</dd>
```

カテゴリ ID の代わりに「仕事」と表示されます。

<!-- 画像: Todo詳細画面のスクリーンショット。Categoryフィールドに実際のカテゴリー名が表示されている様子 -->

### ToString 規約

外部キーの表示には、SwallowKit は以下の優先順位で表示文字列を決定します。

1. `item.name`（存在する場合）
2. `item.title`（存在する場合）
3. `item.id`（フォールバック）

つまり、参照先モデルには UX 向上のために `name` または `title` フィールドを含めるべきです。

## 生成されるコード例

以下は Next.js の一覧・フォーム処理の抜粋です。共有パッケージ名の `@my-app/shared` は、実際の `shared/package.json` の `name` に合わせてください。React では同じ処理を使い、画面遷移を React Router に置き換えます。

### 一覧ページ（page.tsx）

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

    // 外部キー参照データを取得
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
    if (!confirm('本当にこのアイテムを削除しますか？')) return;

    try {
      const res = await fetch(`/api/todo/${id}`, {
        method: 'DELETE',
      });

      if (!res.ok) throw new Error('Failed to delete todo');

      setTodos(todos.filter((item) => item.id !== id));
    } catch (err: any) {
      alert(`エラー: ${err.message}`);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg text-gray-900 dark:text-gray-100">読み込み中...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-red-600 dark:text-red-400">エラー: {error}</div>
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
          新規作成
        </Link>
      </div>

      {todos.length === 0 ? (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          Todo が見つかりません。最初の Todo を作成しましょう！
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
                  操作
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
                      表示
                    </Link>
                    <Link
                      href={`/todo/${item.id}/edit`}
                      className="text-green-600 dark:text-green-400 hover:text-green-900 dark:hover:text-green-300 mr-4"
                    >
                      編集
                    </Link>
                    <button
                      onClick={() => handleDelete(item.id)}
                      className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300"
                    >
                      削除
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

### フォームコンポーネント（TodoForm.tsx）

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
      // Zod で検証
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
        throw new Error(error.error || '保存に失敗しました');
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
        alert(`エラー: ${err.message}`);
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
          <option value="">選択してください</option>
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
          <option value="">選択してください</option>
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
          {loading ? '保存中...' : isEdit ? '更新' : '作成'}
        </button>
        <button
          type="button"
          onClick={() => router.back()}
          className="bg-gray-600 hover:bg-gray-700 dark:bg-gray-500 dark:hover:bg-gray-600 text-white px-6 py-2 rounded"
        >
          キャンセル
        </button>
      </div>
    </form>
  );
}
```

## ベストプラクティス

### 1. モデルの命名規約

- スキーマ名: `camelCase`（サフィックスなし）: `product`, `category`, `todo`
- 型名: `PascalCase`（サフィックスなし）: `Product`, `Category`, `Todo`
- クラス名: `PascalCase`: `Product`, `Category`, `Todo`
- スキーマと型をエクスポート：
  ```typescript
  export const product = z.object({...});
  export type Product = z.infer<typeof product>;
  ```

### 2. 外部キーの命名

- 外部キーフィールドは常に `Id` で終わらせる: `categoryId`, `userId`, `orderId`
- 外部キーには `z.string()` 型を使用（Cosmos DB は文字列 ID を使用）
- 検証メッセージを追加：
  ```typescript
  categoryId: z.string().min(1, "カテゴリは必須です")
  ```

### 3. 表示文字列フィールド

- 外部キーの表示を改善するため、モデルに `name` または `title` フィールドを含める
- 例：
  ```typescript
  export const category = z.object({
    id: z.string(),
    name: z.string().min(1, "名前は必須です"), // 表示に使用
    // ...その他のフィールド
  });
  
  export type Category = z.infer<typeof category>;
  ```

### 4. オプショナル vs 必須フィールド

- 空にできるフィールドには `.optional()` を使用
- デフォルト値を持つフィールドには `.default()` を追加
- 役立つ検証メッセージを提供：
  ```typescript
  name: z.string().min(1, "名前は必須です"),
  description: z.string().optional(),
  isActive: z.boolean().default(true),
  ```

### 5. Enum 値

- 直接表示できる意味のある enum 値を使用：
  ```typescript
  // 良い例
  priority: z.enum(["low", "medium", "high"])
  
  // より良い例（表示に適した値）
  status: z.enum(["pending", "in_progress", "completed", "cancelled"])
  ```

## トラブルシューティング

### スキーマ解析エラー

"Failed to parse モデルファイル" が表示される場合、以下を確認してください。
- ファイルに Zod オブジェクトスキーマの有効なエクスポートがある
- ルートスキーマとして `z.object()` を使用している

### 外部キーが検出されない

以下を確認してください。
- フィールド名が `Id` で終わる（大文字小文字を区別）か、`references` で宣言されている
- フィールド型が `z.string()`
- 参照先モデルのファイルが `shared/models` に存在し、scaffold されている

### 表示名が表示されない

外部キーが名前の代わりに ID を表示する場合：
- 参照先モデルに `name` または `title` フィールドがあることを確認
- 参照先モデルが scaffold されていることを確認
- API エンドポイント `/api/<model>` がデータを返すことを確認

## 生成される CRUD ハンドラー

現在の Scaffold は、モデルごとの Functions ハンドラーと BFF ルートを生成します。共通の `crud-factory.ts` は生成しません。
Next.js の BFF は `lib/api/call-function.ts`、React のマネージド BFF は `bff/src/lib/call-function.ts` で、入力・応答の検証と独立 Functions への通信を共通化します。
業務ロジックとデータアクセスは `functions/` に置きます。変更時はモデルや設定を編集し、plan/apply で再生成してください。管理対象ファイルを直接編集した場合は、再生成の plan で競合を確認します。

## コネクタモデル

Cosmos DB モデルに加えて、SwallowKit はリレーショナルデータベース（MySQL、PostgreSQL、SQL Server）や REST API などの外部データソースと統合する**コネクタモデル**をサポートします。

コネクタモデルも同じ `scaffold` コマンドを使い、BFF ルートや UI コンポーネントも同様に生成されます。違いは生成される Azure Functions コードとモデルのメタデータにあります。

### 仕組み

1. `add-connector` で `swallowkit.config.js` にコネクタを登録
2. `create-model --connector <name>` でモデルを作成
3. モデルがデータソースマッピングを記述する `connectorConfig` オブジェクトをエクスポート
4. `scaffold` がコネクタメタデータを検出し、適切な Functions コードを生成

### コネクタモデルで変わること

| 観点 | 標準モデル (Cosmos DB) | コネクタモデル |
|------|----------------------|--------------|
| Functions コード | Cosmos DB バインディング | SQL クエリ (RDB) または HTTP クライアント (API) |
| Functions 配置先 | `functions/src/` (TS) | `functions/Connectors/` (C#) または同ディレクトリ (TS/Python) |
| BFF ルート | 標準 `callFunction()` | 同一。透過的 |
| UI コンポーネント | フル CRUD | 同一（`operations` を尊重） |
| Cosmos Bicep | 生成される | スキップ |
| 操作 | 全 CRUD | 設定可能（例: 読み取り専用） |

### 読み取り専用モデル

コネクタモデルの `operations` が `getAll` と `getById` のみを含む場合、scaffold は GET エンドポイントだけを生成します。POST・PUT・DELETE ハンドラーは省略されます。

### ローカル開発

`swallowkit dev --mock-connectors` を使うと、コネクタモデル向けに Zod 生成のモックデータを提供するプロキシサーバーが起動します。開発時に実際のデータベースや API 接続は不要です。詳しくは [コネクタガイド](./connector-guide) を参照してください。

## 認証連携

`swallowkit add-auth` で認証がセットアップされている場合、モデルから `authPolicy` をエクスポートすることで、scaffold 生成された Functions にロールベースのアクセス制御を追加できます。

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

// ロールベースアクセス制御
export const authPolicy = { roles: ['admin', 'estimator'] };

// または読み取りと書き込みの権限を分離
// export const authPolicy = { read: ['admin', 'estimator'], write: ['admin'] };
```

`scaffold` が `authPolicy` を検出すると、生成される Functions ハンドラーに認証チェックとロールガードを自動的に注入します。

先に `plan auth` / `apply auth`（または `add-auth`）で認証を設定してください。認証未設定で明示的な `authPolicy` を宣言すると、plan/apply/scaffold はファイルを書き込む前に `auth-policy-without-auth` で blocked になります。空の `{}` は従来どおり明示的なポリシーなしと解釈し、認証を有効にはしません。`nextActions` に従って設定し、再計画してください。宣言されたガードを黙って省くことはありません。また、scaffold は手作業のモデルも含め、不足するエクスポートを `shared/index.ts` に追記し、既存内容を保持します。手動のエクスポート追加も可能で、管理マーカーはありません。

`swallowkit.config.js` で `auth.authorization.defaultPolicy` が `'authenticated'` に設定されている場合、明示的な `authPolicy` エクスポートがなくても、すべての scaffold 生成 Functions はデフォルトで認証が必須になります。

> 💡 セットアップ手順と設定の詳細については **[認証ガイド](./auth-guide)** をご参照ください。

### パーティションキーの設定

デフォルトでは、すべての Cosmos DB コンテナはパーティションキーとして `/id` を使用します。カスタムパーティションキーを使用するには、モデルファイルからエクスポートします。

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

パーティションキーフィールドは Zod スキーマ内に**必ず存在する必要があります**。`scaffold` がカスタム `partitionKey` を検出すると：

- **Bicep テンプレート**は `/id` の代わりに指定されたパーティションキーパスを使用
- **TypeScript Functions** は Cosmos DB 入力バインディングから SDK 直接呼び出しに切り替え（読み取り/更新/削除操作）
- **C# Functions** はポイントリードの代わりにクエリベースのドキュメント検索を使用
- **Python Functions** はドキュメント取得にクロスパーティションクエリを使用
- **更新 API**（TypeScript・C#・Python）は既存のパーティションでアイテムを置き換え、リクエスト本文でパーティションキーの値を変えると `400` を返します。Cosmos DB ではパーティションキーの値を変更できません。値を変えるには、アイテムを削除して作り直してください（2 つの操作は別々に実行され、アトミックではありません）
- **`dev` コマンド**は正しいパーティションキーパスで Cosmos DB コンテナを作成
- **`dev-seeds` コマンド**は正しいパーティションキーパスでコンテナを再作成

`partitionKey` がエクスポートされていない場合、デフォルトの `/id` が使用されます。**既存プロジェクトは変更なしでそのまま動作します**。

## ネストした契約スキーマと参照 URL

インラインのオブジェクトとローカルの `z.object()` 定数は、同じ階層として解析されます。
import したスキーマ、optional／nullable なオブジェクト、オブジェクト配列も子構造を保持します。
埋め込みフィールドがルートに追加されたり、別エンティティの選択欄になったりすることはありません。
フォームでは埋め込みオブジェクトを JSON として編集し、OpenAPI と C#／Python の生成型にも子フィールドを反映します。
import では指定したエクスポートを選ぶため、契約ファイルに複数のスキーマがあり、ファイル名とスキーマ名が異なる場合も扱えます。

参照選択欄の取得 URL は、BFF と3言語のバックエンド生成処理と共通の API ルート解決関数から導出します。
たとえば `GrammarTopic` の API は `/api/grammarTopic`、UI ページは `/grammar-topic` です。
既存 API の URL と参照先モデルの認可ポリシーは維持されます。

既存プロジェクトでは、参照先モデル、参照元モデルの順に plan/apply してください。
通常の所有権・競合確認を経て、影響のある managed フォーム、OpenAPI、ネイティブ型が更新され、
埋め込みオブジェクト用の型ファイルが追加される場合があります。変更のないルートは差分になりません。
generated-once ファイルや利用者による編集の保護も従来どおりです。
import 先の契約ファイルも plan の入力として追跡するため、変更後は新しい plan が必要です。

再生成後は、ローカル定数に切り出す回避策を維持しても、同等のインライン定義に戻しても構いません。
`/api/grammar-topic` から `/api/grammarTopic` へのアプリ側の書き換えは、再生成したフォームの利用開始後、
その別名に依存する他のクライアントがなければ削除できます。この修正は古い未使用の型ファイルを自動削除しません。
生成物の手修正は不要です。

## 次のステップ

- [コネクタガイド](./connector-guide) - 同じ Zod ワークフローで外部データソースを統合
- [認証ガイド](./auth-guide) - 認証とロールベースアクセス制御を追加
- [Zod スキーマ共有](./zod-schema-sharing-guide) - 型安全なスキーマ共有の概念を理解
- [デプロイガイド](./deployment-guide) - アプリケーションを Azure にデプロイ
- [CLI リファレンス](./cli-reference) - 利用可能なすべてのコマンドを学ぶ
- `functions/local.settings.json` で Azure Functions の設定を調べる
- 本番環境用の Cosmos DB 接続を設定
- 生成された UI コンポーネントをブランドに合わせてカスタマイズ
- より多くの SwallowKit 機能については [README](https://github.com/himanago/swallowkit#readme) に戻る


## 既存アプリのレイアウト・テーマへの統合

`swallowkit.config.js` または JSON 設定に任意の `ui.models` を追加します。キーは PascalCase のモデル名です。init に追加フラグは不要で、設定なしの生成結果・既定の遷移は維持されます。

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

Next.js App Router では、4画面が既存の `app/owner/layout.tsx` を継承します。BFF `/api/editorialBrief`、Functions、Cosmos、認可、共有 Zod スキーマは UI の配置から独立しています。

`basePath` は末尾スラッシュのない絶対静的パスです。動的・グループ・非公開セグメント、クエリ、フラグメント、モデル間の重複、API・認証などの予約パスは使えません。遷移先は同一オリジンの静的パスに限定されます。`{id}` は `detailBack`、`editCancel`、`editSuccess` のみで利用でき、ID は `encodeURIComponent` で1セグメントとして埋め込まれます。既定では一覧の戻り先は `/`、その他は一覧です。削除時は一覧の行を更新するか、詳細から一覧へ戻ります。

`classNames` を指定すると生成側のユーティリティクラスを置き換えます。対応スロットは `container`、`heading`、`panel`、`table`、`tableHead`、`row`、`headerCell`、`cell`、`label`、`input`、`button`、`link`、`error`、`text`、`form` です。未指定スロットは空になります。ボタン風のリンクも `link` を使います。確認ダイアログはブラウザー標準です。CSS は利用側のレイアウトやグローバル入口で読み込んでください。構成・入力検証・送信・削除確認・認可は引き続き生成側が担当します。

既存モデルは設定を編集して標準の plan/apply で移行します。

```bash
swallowkit plan scaffold editorial-brief
swallowkit apply scaffold --plan <planId>
# 衝突内容を確認した場合のみ:
swallowkit apply scaffold --plan <planId> --approve
```

plan は新規パス、旧 UI の削除、警告、衝突、`requiresApproval` を表示します。削除は旧標準 CRUD の既知ファイルと台帳上の当該モデルの生成物に限ります。親レイアウトは利用側の所有です。変更済み・台帳未登録の削除元や上書き先には承認が必要です。設定と台帳も fingerprint の検証対象になります。

旧 URL は 404 になります。互換性が必要なら、利用側の `next.config.ts` に旧ルートの完全一致と `/:path*` の転送を追加してください。SWA 認証では新旧それぞれの完全一致と `/root/*` を保護し、具体的な子ルールを広いワイルドカードより先に置きます。兄弟パスまで一致する `/root*` は使わないでください。SWA のみの認証では既存の具体的な制限を保ちながら新パスを保護します。他のプロバイダーでは UI・BFF・バックエンドの認可を維持します。配備時には未認証・権限不足・許可ロールの動作も確認してください。

React も同じ設定を使い、`src/pages/` に配置したルートを自動検出します。既存の owner シェルを共有する場合は、利用側の React Router で `<Outlet />` を持つレイアウトの下に生成ルートを組み込み、二重の自動登録を避けてください。Next.js の layout ファイルは React には適用されません。この表示設定による開発ポート、インフラ、CI/CD、コネクタ、init の既定値の変更はありません。

リポジトリの `examples/crud-ui-integration` に owner レイアウト、CSS、モデル、全設定、4画面の受け入れ手順を用意しています。正確な設定形式と移行コマンドは `swallowkit machine inspect capabilities` でも取得できます。

## 生成した CRUD 画面の文言を差し替える

`lib/crud-messages.ts` を作ると、生成画面の文言を差し替えられます。このファイルは利用側が所有し、scaffold は書き換えません。ファイルがなければ、生成画面はこれまでと変わりません。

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

作成後、モデルごとに `plan scaffold` と `apply scaffold` を実行します。上の import が解決できるのは、最初の apply で `lib/crud-messages-runtime.ts`（型、既定の文言、参照処理）が生成された後です。以降は、文言を変えても再生成は不要です。

- **優先順位**: モデルの文言、`common`、組み込みの文言の順に使います。`{name}` はモデルの `name`、`error` の `{message}` はエラーの内容です。
- **項目**: `label`（表示名）、`description`（説明）、`placeholder`（入力例）、`invalid`（その項目の検証エラーをすべて置き換える文言）、`options`（enum の表示名）を指定できます。保存する値は変わりません。項目名と enum の値は、共有する Zod の型で検査されます。
- **操作と状態**: ボタン、見出し、空の状態、読み込み中、削除の確認、エラーを差し替えられます。すべてのキーは `CrudTextKey` 型で確認できます。`aria-label` にも同じ文言を使います。
- **足りない文言**: `plan scaffold` が `ui-messages-missing` として一覧にします。対象は画面の文言、項目の表示名、enum の表示名です。`description`、`placeholder`、`invalid` は任意なので含みません。import や関数呼び出しで組み立てた部分は読み取れないため、報告しません。
- **対象外**: BFF や Functions が返すエラーの内容は、そのまま `error` の中に表示します。

辞書を削除したときは、使っていたモデルすべてで scaffold を再実行してください。

## 標準 CRUD を作らないモデル

独自の API だけで使うモデルには、`scaffold = false` を宣言します。

```ts
export const scaffold = false;
```

- `verify project` は、このモデルについて `missing-bff-route` と `missing-functions-artifact` を出しません。`inspect routes` にも載りません。
- Cosmos DB のコンテナーと migration は、これまでどおり必要で、同じように作られます。手書きのモデルでは `swallowkit migrations add-model <model>` を使います。
- このモデルに scaffold を実行すると、`model-scaffold-disabled` で止まり、何も書き込みません。
- `dev --mock-connectors` は、このモデルの経路をモックしません。
- 以前に生成したファイルは削除されません。不要なら手動で削除してください。台帳にあるファイルが消えている場合は、引き続き `inspect drift` が報告します。
- ほかのモデルから参照されている場合は、`plan scaffold` が `reference-model-without-crud` を警告します。生成画面が `/api/<model>` から選択肢を読み込むためです。

宣言を加えた後、`verify project` が `manifest-out-of-date` を出すことがあります。表示されたコマンドでプロジェクト情報を更新してください。
