/**
 * Next.js UI コンポーネント生成
 * CRUD 画面（一覧、詳細、新規作成、編集）を生成する
 */

import { getModelApiRoute, FieldInfo, ModelInfo, toCamelCase, toKebabCase } from "./model-parser";
import { ModelAuthPolicy } from "../../types";
import { CrudPageText } from "./ui-messages";

/** auth が有効かつ authPolicy が存在する場合に渡されるオプション */
export interface UIAuthOptions {
  /** モデル固有のロールポリシー */
  authPolicy: ModelAuthPolicy;
  writeRoles?: string[];
  authenticatedFetchImport?: string;
  authContextImport?: string;
}

/**
 * 認証付きCRUDルートを、ページ側のuseAuthと同じAuthProviderで囲むレイアウトを生成する。
 */
/** Lookup state and fetches are per referenced model; several fields may reference the same model. */
function uniqueByReferencedModel(fields: FieldInfo[]): FieldInfo[] {
  const seen = new Set<string>();
  return fields.filter((field) => {
    if (!field.referencedModel || seen.has(field.referencedModel)) return false;
    seen.add(field.referencedModel);
    return true;
  });
}

/** Untyped or inline z.object fields (not references to another model) are edited and shown as JSON. */
function isJsonField(f: FieldInfo): boolean {
  return f.type === "object" && !f.isNestedSchema;
}

export function generateAuthLayout(model: ModelInfo, authOptions?: UIAuthOptions): string | undefined {
  if (!authOptions) return undefined;

  const authContextImport = authOptions.authContextImport ?? '@/lib/auth/auth-context';

  return `import { AuthProvider } from '${authContextImport}';
import type { ReactNode } from 'react';

export default function ${model.name}Layout({
  children,
}: {
  children: ReactNode;
}) {
  return <AuthProvider>{children}</AuthProvider>;
}
`;
}

/**
 * 一覧画面を生成
 */
export function generateListPage(model: ModelInfo, sharedPackageName: string, authOptions?: UIAuthOptions, text = new CrudPageText(model)): string {
  const modelName = model.name;
  const modelCamel = getModelApiRoute(modelName);
  const modelKebab = toKebabCase(modelName);
  
  const hasAuth = !!authOptions;
  const authContextImport = authOptions?.authContextImport ?? '@/lib/auth/auth-context';
  const writeRoles = authOptions?.writeRoles ?? (Array.isArray(authOptions?.authPolicy?.write) ? authOptions.authPolicy.write : authOptions?.authPolicy?.roles);
  const hasWriteRoles = hasAuth && writeRoles && writeRoles.length > 0;
  
  // フィールドから表示するカラムを抽出（id以外の最初の3つ）
  const displayFields = model.fields
    .filter(f => f.name !== 'id')
    .slice(0, 3);
  
  // 外部キーフィールドを検出
  const foreignKeyFields = displayFields.filter(f => f.isForeignKey);
  const hasForeignKeys = foreignKeyFields.length > 0;
  
  // 外部キー用のstate定義を生成
  const foreignKeyStates = uniqueByReferencedModel(foreignKeyFields).map(f => {
    const refModel = f.referencedModel!;
    const refModelCamel = getModelApiRoute(refModel);
    return `  const [${refModelCamel}Map, set${refModel}Map] = useState<Record<string, string>>({});`;
  }).join('\n');
  
  // 外部キーデータのフェッチロジックを生成
  const foreignKeyFetches = uniqueByReferencedModel(foreignKeyFields).map(f => {
    const refModel = f.referencedModel!;
    const refModelCamel = getModelApiRoute(refModel);
    return `    fetch('/api/${refModelCamel}')
      .then(res => res.json())
      .then((data: Array<{ id: string; name?: string; title?: string }>) => {
        const map: Record<string, string> = {};
        data.forEach(item => {
          // name または title フィールドを表示用文字列として使用
          map[item.id] = item.name || item.title || item.id;
        });
        set${refModel}Map(map);
      })
      .catch(err => console.error('Failed to fetch ${refModel}s:', err));`;
  }).join('\n');
  
  const schemaName = model.schemaName;
  // schemaNameとmodelNameが同じ場合はimportエイリアスで名前衝突を回避
  const needsAlias = schemaName === modelName;
  const localSchemaName = needsAlias ? `${toCamelCase(modelName)}Schema` : schemaName;
  const schemaImportLine = needsAlias
    ? `import { ${schemaName} as ${localSchemaName} } from '${sharedPackageName}';`
    : `import { ${schemaName} } from '${sharedPackageName}';`;
  
  return `'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod/v4';
${schemaImportLine}
${hasAuth ? `import { useAuth } from '${authContextImport}';` : ''}${text.header()}

type ${modelName} = z.infer<typeof ${localSchemaName}>;

export default function ${modelName}ListPage() {
  const [${modelCamel}s, set${modelName}s] = useState<${modelName}[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
${hasForeignKeys ? foreignKeyStates : ''}
${hasWriteRoles ? `  const { hasAnyRole } = useAuth();
  const canWrite = hasAnyRole(${JSON.stringify(writeRoles)});` : hasAuth ? `  const { user } = useAuth();
  const canWrite = !!user;` : ''}

  useEffect(() => {
    fetch('/api/${modelCamel}')
      .then((res) => {
        if (!res.ok) throw new Error(${text.js('fetchListFailed')});
        return res.json();
      })
      .then((data) => {
        set${modelName}s(data);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
${hasForeignKeys ? '\n    // Fetch foreign key reference data' : ''}
${hasForeignKeys ? foreignKeyFetches : ''}
  }, []);

  const handleDelete = async (id: string) => {
    if (!confirm(${text.js('confirmDelete')})) return;

    try {
      const res = await fetch(\`/api/${modelCamel}/\${id}\`, {
        method: 'DELETE',
      });

      if (!res.ok) throw new Error(${text.js('deleteFailed')});

      set${modelName}s(${modelCamel}s.filter((item) => item.id !== id));
    } catch (err) {
      alert(${text.caughtError()});
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg text-gray-900 dark:text-gray-100">${text.jsx('loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-red-600 dark:text-red-400">${text.errorJsx('error')}</div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mb-4">
        <Link
          href="/"
          className="text-blue-600 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 text-sm"
        >
          ← ${text.jsx('home')}
        </Link>
      </div>
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">${text.jsx('listTitle')}</h1>
${hasAuth ? `        {canWrite && (
          <Link
            href="/${modelKebab}/new"
            className="bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white px-4 py-2 rounded"${text.aria('createNew')}
          >
            ${text.jsx('createNew')}
          </Link>
        )}` : `        <Link
          href="/${modelKebab}/new"
          className="bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white px-4 py-2 rounded"${text.aria('createNew')}
        >
          ${text.jsx('createNew')}
        </Link>`}
      </div>

      {${modelCamel}s.length === 0 ? (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          ${text.jsx('empty')}
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700"${text.aria('listTitle')}>
            <thead className="bg-gray-50 dark:bg-gray-900">
              <tr>
${displayFields.map(f => {
  const headerLabel = f.isNestedSchema && f.nestedModelName
    ? f.nestedModelName
    : (f.isForeignKey && f.referencedModel ? f.referencedModel : f.name);
  return `                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  ${text.label(f, headerLabel)}
                </th>`;
}).join('\n')}
                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  ${text.jsx('actions')}
                </th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
              {${modelCamel}s.map((item) => (
                <tr key={item.id} className="hover:bg-gray-50 dark:hover:bg-gray-700">
${displayFields.map(f => {
  if (f.isNestedSchema && f.nestedModelName) {
    const displayField = f.nestedDisplayField || 'name';
    if (f.isArray) {
      return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {Array.isArray(item.${f.name}) ? item.${f.name}.map((ref: unknown) => (ref as { ${displayField}?: string } | null)?.${displayField} || '-').join(', ') : '-'}
                  </td>`;
    } else {
      return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {item.${f.name}?.${displayField} || '-'}
                  </td>`;
    }
  } else if (f.isForeignKey && f.referencedModel) {
    const refModel = f.referencedModel;
    const refModelCamel = getModelApiRoute(refModel);
    if (f.isOptional || f.isNullable) {
      return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {item.${f.name} ? ${refModelCamel}Map[item.${f.name}] || item.${f.name} : '-'}
                  </td>`;
    }
    return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {${refModelCamel}Map[item.${f.name}] || item.${f.name}}
                  </td>`;
  } else if (isJsonField(f)) {
    return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    {item.${f.name} === undefined ? '-' : JSON.stringify(item.${f.name})}
                  </td>`;
  } else {
    return `                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                    ${text.value(f, `item.${f.name}`)}
                  </td>`;
  }
}).join('\n')}
                  <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                    <Link
                      href={\`/${modelKebab}/\${item.id}\`}
                      className="text-blue-600 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 mr-4"${text.aria('view')}
                    >
                      ${text.jsx('view')}
                    </Link>
${hasAuth ? `                    {canWrite && (
                      <>
                        <Link
                          href={\`/${modelKebab}/\${item.id}/edit\`}
                          className="text-green-600 dark:text-green-400 hover:text-green-900 dark:hover:text-green-300 mr-4"${text.aria('edit')}
                        >
                          ${text.jsx('edit')}
                        </Link>
                        <button
                          onClick={() => handleDelete(item.id)}
                          className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300"${text.aria('delete')}
                        >
                          ${text.jsx('delete')}
                        </button>
                      </>
                    )}` : `                    <Link
                      href={\`/${modelKebab}/\${item.id}/edit\`}
                      className="text-green-600 dark:text-green-400 hover:text-green-900 dark:hover:text-green-300 mr-4"${text.aria('edit')}
                    >
                      ${text.jsx('edit')}
                    </Link>
                    <button
                      onClick={() => handleDelete(item.id)}
                      className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300"${text.aria('delete')}
                    >
                      ${text.jsx('delete')}
                    </button>`}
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
`;
}

/**
 * 詳細画面を生成
 */
export function generateDetailPage(model: ModelInfo, sharedPackageName: string, authOptions?: UIAuthOptions, text = new CrudPageText(model)): string {
  const modelName = model.name;
  const modelCamel = getModelApiRoute(modelName);
  const modelKebab = toKebabCase(modelName);
  
  const hasAuth = !!authOptions;
  const authContextImport = authOptions?.authContextImport ?? '@/lib/auth/auth-context';
  const writeRoles = authOptions?.writeRoles ?? (Array.isArray(authOptions?.authPolicy?.write) ? authOptions.authPolicy.write : authOptions?.authPolicy?.roles);
  const hasWriteRoles = hasAuth && writeRoles && writeRoles.length > 0;
  
  // 外部キーフィールドを検出
  const foreignKeyFields = model.fields.filter(f => f.isForeignKey);
  const hasForeignKeys = foreignKeyFields.length > 0;
  
  // 外部キー用のstate定義を生成
  const foreignKeyStates = uniqueByReferencedModel(foreignKeyFields).map(f => {
    const refModel = f.referencedModel!;
    const refModelCamel = getModelApiRoute(refModel);
    return `  const [${refModelCamel}Map, set${refModel}Map] = useState<Record<string, string>>({});`;
  }).join('\n');
  
  // 外部キーデータのフェッチロジックを生成
  const foreignKeyFetches = uniqueByReferencedModel(foreignKeyFields).map(f => {
    const refModel = f.referencedModel!;
    const refModelCamel = getModelApiRoute(refModel);
    return `    fetch('/api/${refModelCamel}')
      .then(res => res.json())
      .then((data: Array<{ id: string; name?: string; title?: string }>) => {
        const map: Record<string, string> = {};
        data.forEach(item => {
          map[item.id] = item.name || item.title || item.id;
        });
        set${refModel}Map(map);
      })
      .catch(err => console.error('Failed to fetch ${refModel}s:', err));`;
  }).join('\n');
  
  const schemaName = model.schemaName;
  // Zod公式パターン対応: schemaNameとmodelNameが同じ場合はimportエイリアスで名前衝突を回避
  const needsAlias = schemaName === modelName;
  const localSchemaName = needsAlias ? `${toCamelCase(modelName)}Schema` : schemaName;
  const schemaImportLine = needsAlias
    ? `import { ${schemaName} as ${localSchemaName} } from '${sharedPackageName}';`
    : `import { ${schemaName} } from '${sharedPackageName}';`;
  
  return `'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { z } from 'zod/v4';
${schemaImportLine}
${hasAuth ? `import { useAuth } from '${authContextImport}';` : ''}${text.header()}

type ${modelName} = z.infer<typeof ${localSchemaName}>;

export default function ${modelName}DetailPage() {
  const params = useParams();
  const router = useRouter();
  const [${modelCamel}, set${modelName}] = useState<${modelName} | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
${hasForeignKeys ? foreignKeyStates : ''}
${hasWriteRoles ? `  const { hasAnyRole } = useAuth();
  const canWrite = hasAnyRole(${JSON.stringify(writeRoles)});` : hasAuth ? `  const { user } = useAuth();
  const canWrite = !!user;` : ''}

  useEffect(() => {
    const id = params?.id as string;
    if (!id) return;

    fetch(\`/api/${modelCamel}/\${id}\`)
      .then((res) => {
        if (!res.ok) throw new Error(${text.js('fetchFailed')});
        return res.json();
      })
      .then((data) => {
        set${modelName}(data);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
${hasForeignKeys ? '\n    // Fetch foreign key reference data' : ''}
${hasForeignKeys ? foreignKeyFetches : ''}
  }, [params]);

  const handleDelete = async () => {
    if (!confirm(${text.js('confirmDelete')})) return;

    try {
      const res = await fetch(\`/api/${modelCamel}/\${params?.id}\`, {
        method: 'DELETE',
      });

      if (!res.ok) throw new Error(${text.js('deleteFailed')});

      router.push('/${modelKebab}');
    } catch (err) {
      alert(${text.caughtError()});
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg text-gray-900 dark:text-gray-100">${text.jsx('loading')}</div>
      </div>
    );
  }

  if (error || !${modelCamel}) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-red-600 dark:text-red-400">${text.errorJsx(`error || ${text.js('notFound')}`)}</div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="max-w-2xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">${text.jsx('detailTitle')}</h1>
${hasAuth ? `          {canWrite && (
            <div className="space-x-2">
              <Link
                href={\`/${modelKebab}/\${${modelCamel}.id}/edit\`}
                className="inline-flex items-center bg-green-600 hover:bg-green-700 dark:bg-green-500 dark:hover:bg-green-600 text-white px-4 py-2 rounded"${text.aria('edit')}
              >
                ${text.jsx('edit')}
              </Link>
              <button
                onClick={handleDelete}
                className="inline-flex items-center bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-600 text-white px-4 py-2 rounded"${text.aria('delete')}
              >
                ${text.jsx('delete')}
              </button>
            </div>
          )}` : `          <div className="space-x-2">
            <Link
              href={\`/${modelKebab}/\${${modelCamel}.id}/edit\`}
              className="inline-flex items-center bg-green-600 hover:bg-green-700 dark:bg-green-500 dark:hover:bg-green-600 text-white px-4 py-2 rounded"${text.aria('edit')}
            >
              ${text.jsx('edit')}
            </Link>
            <button
              onClick={handleDelete}
              className="inline-flex items-center bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-600 text-white px-4 py-2 rounded"${text.aria('delete')}
            >
              ${text.jsx('delete')}
            </button>
          </div>`}
        </div>

        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg p-6">
          <dl className="space-y-4">
${model.fields.map(f => {
  if (f.isNestedSchema && f.nestedModelName) {
    const displayField = f.nestedDisplayField || 'name';
    const label = f.nestedModelName;
    if (f.isArray) {
      return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, label)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{Array.isArray(${modelCamel}.${f.name}) ? ${modelCamel}.${f.name}.map((ref: unknown) => (ref as { ${displayField}?: string } | null)?.${displayField} || '-').join(', ') : '-'}</dd>
            </div>`;
    } else {
      return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, label)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{${modelCamel}.${f.name}?.${displayField} || '-'}</dd>
            </div>`;
    }
  } else if (f.isForeignKey && f.referencedModel) {
    const refModel = f.referencedModel;
    const refModelCamel = getModelApiRoute(refModel);
    if (f.isOptional || f.isNullable) {
      return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, refModel)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{${modelCamel}.${f.name} ? ${refModelCamel}Map[${modelCamel}.${f.name}] || ${modelCamel}.${f.name} : '-'}</dd>
            </div>`;
    }
    return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, refModel)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{${refModelCamel}Map[${modelCamel}.${f.name}] || ${modelCamel}.${f.name}}</dd>
            </div>`;
  } else if (isJsonField(f)) {
    return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, f.name)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100"><pre className="whitespace-pre-wrap">{${modelCamel}.${f.name} === undefined ? '-' : JSON.stringify(${modelCamel}.${f.name}, null, 2)}</pre></dd>
            </div>`;
  } else {
    return `            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">${text.label(f, f.name)}</dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">${text.value(f, `${modelCamel}.${f.name}`)}</dd>
            </div>`;
  }
}).join('\n')}
          </dl>
        </div>

        <div className="mt-6">
          <Link
            href="/${modelKebab}"
            className="text-blue-600 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300"
          >
            &larr; ${text.jsx('backToList')}
          </Link>
        </div>
      </div>
    </div>
  );
}
`;
}

/**
 * フォームコンポーネントを生成
 */
export function generateFormComponent(model: ModelInfo, sharedPackageName: string, text = new CrudPageText(model)): string {
  const modelName = model.name;
  const modelCamel = getModelApiRoute(modelName);
  const schemaName = model.schemaName;
  const managedFields = model.fields
    .filter(field => ['id', 'createdAt', 'updatedAt'].includes(field.name))
    .map(field => `${field.name}: true`).join(', ');
  // Zod公式パターン対応: schemaNameとmodelNameが同じ場合はimportエイリアスで名前衝突を回避
  const needsAlias = schemaName === modelName;
  const localSchemaName = needsAlias ? `${toCamelCase(modelName)}Schema` : schemaName;
  const schemaImportLine = needsAlias
    ? `import { ${schemaName} as ${localSchemaName} } from '${sharedPackageName}';`
    : `import { ${schemaName} } from '${sharedPackageName}';`;
  
  // id, createdAt, updatedAt 以外のフィールド
  const formFields = model.fields.filter(f => 
    f.name !== 'id' && 
    f.name !== 'createdAt' && 
    f.name !== 'updatedAt'
  );
  // 外部キーフィールドを抽出
  const foreignKeyFields = formFields.filter(f => f.isForeignKey);
  const hasForignKeys = foreignKeyFields.length > 0;
  
  // ネストスキーマフィールドを抽出
  const nestedSchemaFields = formFields.filter(f => f.isNestedSchema);
  const hasNestedSchemas = nestedSchemaFields.length > 0;
  
  // useEffect が必要かどうか
  const needsUseEffect = hasForignKeys || hasNestedSchemas;
  
  // ネストスキーマ用のstate定義を生成
  const nestedSchemaStates = nestedSchemaFields.map(f => {
    const refModelCamel = getModelApiRoute(f.nestedModelName!);
    const refModelPascal = f.nestedModelName!;
    return `  const [${refModelCamel}Options, set${refModelPascal}Options] = useState<Array<{ id: string; name: string }>>([]);`;
  }).join('\n');
  
  // ネストスキーマデータのフェッチロジック
  const nestedSchemaFetches = nestedSchemaFields.map(f => {
    const refModelCamel = getModelApiRoute(f.nestedModelName!);
    const refModelPascal = f.nestedModelName!;
    const displayField = f.nestedDisplayField || 'name';
    return `    // ${refModelPascal} の一覧を取得
    fetch('/api/${refModelCamel}')
      .then(res => res.json())
      .then(data => set${refModelPascal}Options(data.map((item: Record<string, string>) => ({ id: item.id, name: item.${displayField} || item.name || item.title || item.id }))))
      .catch(err => console.error('Failed to load ${refModelPascal} options:', err));`;
  }).join('\n');
  
  return `'use client';

import { useState, FormEvent${needsUseEffect ? ', useEffect' : ''} } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod/v4';
${schemaImportLine}${text.header()}

// Input schema: SwallowKit-managed fields (id, createdAt, updatedAt) are optional
// These fields are ignored by the backend and auto-managed
const ${modelName}InputSchema = ${localSchemaName}.partial({ ${managedFields} });

type ${modelName} = z.infer<typeof ${localSchemaName}>;

interface ${modelName}FormProps {
  initialData?: ${modelName};
  isEdit?: boolean;
}

export default function ${modelName}Form({ initialData, isEdit = false }: ${modelName}FormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
${hasForignKeys ? uniqueByReferencedModel(foreignKeyFields).map(f => `  const [${toCamelCase(f.referencedModel!)}Options, set${f.referencedModel}Options] = useState<Array<{ id: string; name: string }>>([]);`).join('\n') : ''}
${hasNestedSchemas ? nestedSchemaStates : ''}
  
  const [formData, setFormData] = useState({
${formFields.map(f => {
  // ネストスキーマの場合は参照ID（単一: string, 配列: string[]）を管理
  if (f.isNestedSchema) {
    if (f.isArray) {
      return `    ${f.name}Ids: initialData?.${f.name} ? (Array.isArray(initialData.${f.name}) ? initialData.${f.name}.map((item: { id: string }) => item.id) : []) : [] as string[],`;
    } else {
      return `    ${f.name}Id: initialData?.${f.name}?.id ?? '',`;
    }
  }
  
  // インラインオブジェクトは JSON テキストとして編集する
  if (isJsonField(f)) {
    return `    ${f.name}: initialData?.${f.name} !== undefined ? JSON.stringify(initialData.${f.name}, null, 2) : '',`;
  }

  let defaultValue = "''";
  if (f.isArray) {
    // Array の場合は空文字列（カンマ区切りで入力するため）
    defaultValue = "''";
  } else if (f.type === 'number') {
    // Number の場合も空文字列を許容（オプショナル対応）
    defaultValue = "''";
  } else if (f.type === 'boolean') {
    defaultValue = 'false';
  } else {
    defaultValue = "''";
  }
  
  // initialData からの取得も型に応じて変換
  if (f.isArray) {
    return `    ${f.name}: initialData?.${f.name} ? (Array.isArray(initialData.${f.name}) ? initialData.${f.name}.join(', ') : '') : ${defaultValue},`;
  } else if (f.type === 'number') {
    return `    ${f.name}: initialData?.${f.name} !== undefined ? String(initialData.${f.name}) : ${defaultValue},`;
  }
  return `    ${f.name}: initialData?.${f.name} ?? ${defaultValue},`;
}).join('\n')}
  });
${needsUseEffect ? `
  // 参照データの選択肢を取得
  useEffect(() => {
${hasForignKeys ? uniqueByReferencedModel(foreignKeyFields).map(f => `    // ${f.referencedModel} の一覧を取得
    fetch('/api/${getModelApiRoute(f.referencedModel!)}')
      .then(res => res.json())
      .then(data => set${f.referencedModel}Options(data.map((item: Record<string, string>) => ({ id: item.id, name: item.name || item.title || item.id }))))
      .catch(err => console.error('Failed to load ${f.referencedModel} options:', err));`).join('\n') : ''}
${hasNestedSchemas ? nestedSchemaFetches : ''}
  }, []);
` : ''}
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrors({});

    try {
      // Array フィールドをカンマ区切りから配列に変換
      const submitData: Record<string, unknown> = { ...formData };
${formFields.filter(isJsonField).length > 0 ? `      // JSON フィールド（インラインオブジェクト）を解析
${formFields.filter(isJsonField).map(f => `      if (submitData.${f.name} === '') {
        submitData.${f.name} = undefined;
      } else if (typeof submitData.${f.name} === 'string') {
        try {
          submitData.${f.name} = JSON.parse(submitData.${f.name});
        } catch {
          setErrors({ ${f.name}: ${text.invalid(`'${f.name}'`, text.js('invalidJson'))} });
          setLoading(false);
          return;
        }
      }`).join('\n')}
` : ''}${formFields.filter(f => f.isArray && !f.isNestedSchema && !isJsonField(f)).map(f => `      if (typeof submitData.${f.name} === 'string') {
        submitData.${f.name} = submitData.${f.name}.split(',').map((s: string) => s.trim()).filter((s: string) => s.length > 0);
      }`).join('\n')}
${formFields.filter(f => f.enumValues && f.enumValues.length > 0).length > 0 ? `
      // Enum フィールドの空文字列を undefined に変換（.default() を有効にする）
${formFields.filter(f => f.enumValues && f.enumValues.length > 0).map(f => `      if (submitData.${f.name} === '') {
        submitData.${f.name} = undefined;
      }`).join('\n')}` : ''}
${formFields.filter(f => f.type === 'number').length > 0 ? `
      // Number フィールドを変換（空文字列 → undefined、文字列 → 数値）
${formFields.filter(f => f.type === 'number').map(f => `      if (submitData.${f.name} === '' || submitData.${f.name} === null) {
        submitData.${f.name} = undefined;
      } else if (typeof submitData.${f.name} === 'string') {
        submitData.${f.name} = Number(submitData.${f.name});
      }`).join('\n')}` : ''}
${hasNestedSchemas ? `
      // ネストスキーマ参照をIDからオブジェクトに変換
${nestedSchemaFields.map(f => {
  const refModelCamel = getModelApiRoute(f.nestedModelName!);
  const refModelPascal = f.nestedModelName!;
  if (f.isArray) {
    return `      // ${refModelPascal} 配列参照の変換
      if (submitData.${f.name}Ids) {
        submitData.${f.name} = (submitData.${f.name}Ids as string[])
          .map((refId: string) => ${refModelCamel}Options.find(opt => opt.id === refId))
          .filter(Boolean);
        delete submitData.${f.name}Ids;
      }`;
  } else {
    return `      // ${refModelPascal} 単一参照の変換
      if (submitData.${f.name}Id) {
        const selected = ${refModelCamel}Options.find(opt => opt.id === submitData.${f.name}Id);
        submitData.${f.name} = selected || undefined;
        delete submitData.${f.name}Id;
      } else {
        submitData.${f.name} = undefined;
        delete submitData.${f.name}Id;
      }`;
  }
}).join('\n')}
` : ''}
      
      // Validate input (excluding SwallowKit-managed fields)
      ${modelName}InputSchema.parse(submitData);

      const url = isEdit ? \`/api/${modelCamel}/\${initialData!.id}\` : '/api/${modelCamel}';
      const method = isEdit ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submitData),
      });

      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || ${text.js('saveFailed')});
      }

      router.push('/${toKebabCase(modelName)}');
    } catch (err) {
      if (err instanceof z.ZodError) {
        // Zod validation errors
        const fieldErrors: Record<string, string> = {};
        err.issues.forEach((issue) => {
          const field = String(issue.path[0]);
          fieldErrors[field] = ${text.invalid('field', 'issue.message')};
        });
        setErrors(fieldErrors);
      } else {
        alert(${text.caughtError()});
      }
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6"${text.formAria()}>
${formFields.map(f => {
  // ネストスキーマの場合はセレクトボックス（単一）またはマルチセレクト（配列）
  if (f.isNestedSchema && f.nestedModelName) {
    const optionsVar = `${toCamelCase(f.nestedModelName)}Options`;
    const label = f.nestedModelName;
    
    if (f.isArray) {
      // 配列参照: マルチセレクト
      return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, label)}${!f.isOptional ? ' *' : ''} <span className="text-xs text-gray-500">${text.jsx('multipleHint')}</span>
        </label>
        <select
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          multiple
          value={formData.${f.name}Ids}
          onChange={(e) => {
            const selected = Array.from(e.target.selectedOptions, option => option.value);
            setFormData({ ...formData, ${f.name}Ids: selected });
          }}
className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400 min-h-[120px]"
          ${!f.isOptional ? 'required' : ''}
        >
          {${optionsVar}.map((option) => (
            <option key={option.id} value={option.id}>{option.name}</option>
          ))}
        </select>
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
    } else {
      // 単一オブジェクト参照: セレクトボックス
      return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, label)}${!f.isOptional ? ' *' : ''}
        </label>
        <select
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          value={formData.${f.name}Id}
          onChange={(e) => setFormData({ ...formData, ${f.name}Id: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        >
          <option value="">${text.selectPlaceholder(f)}</option>
          {${optionsVar}.map((option) => (
            <option key={option.id} value={option.id}>{option.name}</option>
          ))}
        </select>
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
    }
  }
  
  // 外部キーの場合は参照先モデルのドロップダウン
  if (f.isForeignKey && f.referencedModel) {
    const optionsVar = `${toCamelCase(f.referencedModel)}Options`;
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.referencedModel)}${!f.isOptional ? ' *' : ''}
        </label>
        <select
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        >
          <option value="">${text.selectPlaceholder(f)}</option>
          {${optionsVar}.map((option) => (
            <option key={option.id} value={option.id}>{option.name}</option>
          ))}
        </select>
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // Enum の場合は select 要素
  if (f.enumValues && f.enumValues.length > 0) {
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''}
        </label>
        <select
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        >
          <option value="">${text.selectPlaceholder(f)}</option>
${f.enumValues.map(v => `          <option value="${v}">${text.option(f, v)}</option>`).join('\n')}
        </select>
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // Boolean の場合は checkbox
  if (f.type === 'boolean') {
    return `      <div className="flex items-center">
        <input
          type="checkbox"
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          checked={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.checked })}
          className="h-4 w-4 text-blue-600 dark:text-blue-400 focus:ring-blue-500 dark:focus:ring-blue-400 border border-gray-300 dark:border-gray-600 rounded"
        />
        <label htmlFor="${f.name}" className="ml-2 block text-sm text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}
        </label>
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // インラインオブジェクトは JSON テキストエリア
  if (isJsonField(f)) {
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''} <span className="text-xs text-gray-500">${text.jsx('jsonHint')}</span>
        </label>
        <textarea
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f, true)}
          rows={4}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 font-mono focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        />
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }

  // Array の場合はカンマ区切りテキスト
  if (f.isArray) {
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''} <span className="text-xs text-gray-500">${text.jsx('arrayHint')}</span>
        </label>
        <input
          type="text"
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          ${text.arrayPlaceholder(f)}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        />
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // Number の場合
  if (f.type === 'number') {
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''}
        </label>
        <input
          type="number"
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f, true)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        />
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // Date の場合
  if (f.type === 'date') {
    return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''}
        </label>
        <input
          type="date"
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        />
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
  }
  
  // デフォルト: text input
  return `      <div>
        <label htmlFor="${f.name}" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          ${text.label(f, f.name)}${!f.isOptional ? ' *' : ''}
        </label>
        <input
          type="text"
          id="${f.name}"
          name="${f.name}"${text.controlAttributes(f, true)}
          value={formData.${f.name}}
          onChange={(e) => setFormData({ ...formData, ${f.name}: e.target.value })}
          className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm px-3 py-2 focus:border-blue-500 focus:ring-blue-500 dark:focus:border-blue-400 dark:focus:ring-blue-400"
          ${!f.isOptional ? 'required' : ''}
        />
${text.description(f)}        {errors.${f.name} && (
          <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.${f.name}}</p>
        )}
      </div>`;
}).join('\n\n')}

      <div className="flex gap-4">
        <button
          type="submit"
          disabled={loading}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded disabled:opacity-50"
        >
          {loading ? ${text.js('saving')} : isEdit ? ${text.js('update')} : ${text.js('create')}}
        </button>
        <button
          type="button"
          onClick={() => router.push('/${toKebabCase(modelName)}')}
          className="bg-gray-300 hover:bg-gray-400 text-gray-800 px-4 py-2 rounded"
        >
          ${text.jsx('cancel')}
        </button>
      </div>
    </form>
  );
}
`;
}

/**
 * 新規作成画面を生成
 */
export function generateNewPage(model: ModelInfo, authOptions?: UIAuthOptions, text = new CrudPageText(model)): string {
  const modelName = model.name;
  const modelKebab = toKebabCase(modelName);
  
  const hasAuth = !!authOptions;
  const authContextImport = authOptions?.authContextImport ?? '@/lib/auth/auth-context';
  const writeRoles = authOptions?.writeRoles ?? (Array.isArray(authOptions?.authPolicy?.write) ? authOptions.authPolicy.write : authOptions?.authPolicy?.roles);
  const hasWriteRoles = hasAuth && writeRoles && writeRoles.length > 0;
  
  if (!hasAuth) {
    return `import ${modelName}Form from '../_components/${modelName}Form';${text.header()}

export default function New${modelName}Page() {
  return (
    <div className="container mx-auto px-4 py-8">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-6">${text.jsx('createTitle')}</h1>
        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg p-6">
          <${modelName}Form />
        </div>
      </div>
    </div>
  );
}
`;
  }
  
  return `'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import ${modelName}Form from '../_components/${modelName}Form';
import { useAuth } from '${authContextImport}';${text.header()}

export default function New${modelName}Page() {
  const router = useRouter();
${hasWriteRoles ? `  const { hasAnyRole, loading } = useAuth();
  const canWrite = hasAnyRole(${JSON.stringify(writeRoles)});` : `  const { user, loading } = useAuth();
  const canWrite = !!user;`}

  useEffect(() => {
    if (!loading && !canWrite) {
      router.push('/${modelKebab}');
    }
  }, [loading, canWrite, router]);

  if (loading) {
    return <div className="flex items-center justify-center min-h-screen"><div className="text-lg">${text.jsx('loading')}</div></div>;
  }

  if (!canWrite) return null;

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-6">${text.jsx('createTitle')}</h1>
        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg p-6">
          <${modelName}Form />
        </div>
      </div>
    </div>
  );
}
`;
}

/**
 * 編集画面を生成
 */
export function generateEditPage(model: ModelInfo, sharedPackageName: string, authOptions?: UIAuthOptions, text = new CrudPageText(model)): string {
  const modelName = model.name;
  const modelCamel = getModelApiRoute(modelName);
  const modelKebab = toKebabCase(modelName);
  
  const hasAuth = !!authOptions;
  const authContextImport = authOptions?.authContextImport ?? '@/lib/auth/auth-context';
  const writeRoles = authOptions?.writeRoles ?? (Array.isArray(authOptions?.authPolicy?.write) ? authOptions.authPolicy.write : authOptions?.authPolicy?.roles);
  const hasWriteRoles = hasAuth && writeRoles && writeRoles.length > 0;
  
  const schemaName = model.schemaName;
  // Zod公式パターン対応: schemaNameとmodelNameが同じ場合はimportエイリアスで名前衝突を回避
  const needsAlias = schemaName === modelName;
  const localSchemaName = needsAlias ? `${toCamelCase(modelName)}Schema` : schemaName;
  const schemaImportLine = needsAlias
    ? `import { ${schemaName} as ${localSchemaName} } from '${sharedPackageName}';`
    : `import { ${schemaName} } from '${sharedPackageName}';`;
  
  return `'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import ${modelName}Form from '../../_components/${modelName}Form';
import { z } from 'zod/v4';
${schemaImportLine}
${hasAuth ? `import { useAuth } from '${authContextImport}';` : ''}${text.header()}

type ${modelName} = z.infer<typeof ${localSchemaName}>;

export default function Edit${modelName}Page() {
  const params = useParams();
${hasAuth ? '  const router = useRouter();' : ''}
  const [${modelCamel}, set${modelName}] = useState<${modelName} | null>(null);
  const [loading, setLoading] = useState(true);
${hasWriteRoles ? `  const { hasAnyRole, loading: authLoading } = useAuth();
  const canWrite = hasAnyRole(${JSON.stringify(writeRoles)});` : hasAuth ? `  const { user, loading: authLoading } = useAuth();
  const canWrite = !!user;` : ''}
${hasAuth ? `
  useEffect(() => {
    if (!authLoading && !canWrite) {
      router.push('/${modelKebab}');
    }
  }, [authLoading, canWrite, router]);
` : ''}

  useEffect(() => {
    const id = params?.id as string;
    if (!id) return;

    fetch(\`/api/${modelCamel}/\${id}\`)
      .then((res) => res.json())
      .then((data) => {
        set${modelName}(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [params]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg">${text.jsx('loading')}</div>
      </div>
    );
  }

  if (!${modelCamel}) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-red-600">${text.jsx('notFound')}</div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-6">${text.jsx('editTitle')}</h1>
        <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg p-6">
          <${modelName}Form initialData={${modelCamel}} isEdit={true} />
        </div>
      </div>
    </div>
  );
}
`;
}
