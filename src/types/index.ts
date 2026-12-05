/**
 * SwallowKit の基本型定義
 */

// サーバー関数の実行モード
export type ServerFnMode = "auto" | "force-server" | "force-client";

export type BackendLanguage = "typescript" | "csharp" | "python";
export type FrontendFramework = "nextjs" | "react";

// useServerFn のオプション
export interface UseServerFnOptions {
  mode?: ServerFnMode;
  refetchOnMount?: boolean;
  enabled?: boolean;
  // Next.js キャッシュオプション（内部で使用）
  cache?: boolean;
  revalidate?: number | false;
  tags?: string[];
}

// useServerFn の戻り値
export interface UseServerFnResult<TResult> {
  data: TResult | null;
  loading: boolean;
  error: any;
  refetch: () => void;
}

// コネクタの操作種別
export type ConnectorOperation = "getAll" | "getById" | "create" | "update" | "delete";

// RDB コネクタ設定
export interface RdbConnectorConfig {
  type: "rdb";
  provider: "mysql" | "postgres" | "sqlserver";
  connectionEnvVar: string;
}

// API コネクタの認証設定
export interface ApiConnectorAuth {
  type: "apiKey" | "bearer" | "oauth2";
  envVar: string;
  placement?: "query" | "header";
  paramName?: string;
}

// API コネクタ設定
export interface ApiConnectorConfig {
  type: "api";
  baseUrlEnvVar: string;
  auth?: ApiConnectorAuth;
}

// コネクタ設定の共用型
export type ConnectorDefinition = RdbConnectorConfig | ApiConnectorConfig;

// モデルに付与するコネクタメタデータ（RDB用）
export interface RdbModelConnectorConfig {
  connector: string;
  operations: readonly ConnectorOperation[];
  table: string;
  idColumn?: string;
}

// モデルに付与するコネクタメタデータ（API用）
export interface ApiModelConnectorConfig {
  connector: string;
  operations: readonly ConnectorOperation[];
  endpoints?: Partial<Record<ConnectorOperation, string>>;
}

// モデルに付与するコネクタメタデータの共用型
export type ModelConnectorConfig = RdbModelConnectorConfig | ApiModelConnectorConfig;

// 認証プロバイダー種別
export type AuthProvider = "custom-jwt" | "swa" | "external-token" | "swa-custom" | "none";

// custom-jwt プロバイダー設定
export interface CustomJwtConfig {
  userConnector: string;
  userTable: string;
  loginIdColumn: string;
  passwordHashColumn: string;
  rolesColumn: string;
  jwtSecretEnv?: string;
  tokenExpiry?: string;
}

// SWA 認証設定（将来用）
export interface SwaAuthConfig {
  allowedProviders?: string[];
  roleSource?: "swa-roles" | "connector";
  roleConnector?: string;
}

// 認可設定
export interface AuthorizationConfig {
  defaultPolicy?: "authenticated" | "anonymous" | "public" | string;
  policies?: Record<string, AuthorizationPolicy>;
}

export interface AuthorizationPolicy {
  schemes: string[];
  roles?: string[];
}

export interface AuthSchemeConfig {
  provider: AuthProvider;
  customJwt?: CustomJwtConfig;
  swa?: SwaAuthConfig;
}

// 認証設定
export interface AuthConfig {
  provider?: AuthProvider;
  schemes?: Record<string, AuthSchemeConfig>;
  customJwt?: CustomJwtConfig;
  swa?: SwaAuthConfig;
  authorization?: AuthorizationConfig;
}

// モデルに付与する認可ポリシー
export interface ModelAuthPolicy {
  roles?: string[];
  read?: string[] | string;
  write?: string[] | string;
  policy?: string;
}

export interface NormalizedAuthConfig extends Omit<AuthConfig, "schemes" | "authorization"> {
  schemes: Record<string, AuthSchemeConfig>;
  authorization: AuthorizationConfig & { defaultPolicy: string; policies: Record<string, AuthorizationPolicy> };
}

export interface AuthPrincipal {
  subject: string;
  scheme: string;
  issuer: string;
  roles: string[];
  claims: Record<string, unknown>;
  /** @deprecated Use subject. */
  userId?: string;
  /** @deprecated Read provider data from claims. */
  userDetails?: string;
}

export const CRUD_THEME_SLOTS = ['container', 'heading', 'panel', 'table', 'tableHead', 'row', 'headerCell', 'cell', 'label', 'input', 'button', 'link', 'error', 'text', 'form'] as const;
export type CrudThemeSlot = typeof CRUD_THEME_SLOTS[number];
export interface ModelUIConfig {
  /** Absolute, static UI route. Does not change the BFF or backend API. */
  basePath?: string;
  /** CSS classes owned by the application; replaces generated utility classes. */
  classNames?: Partial<Record<CrudThemeSlot, string>>;
  /** Same-origin paths. {id} is supported only in detailBack/editCancel/editSuccess. */
  navigation?: Partial<Record<'listBack' | 'detailBack' | 'createCancel' | 'createSuccess' | 'editCancel' | 'editSuccess', string>>;
}

// CLI設定の型
export interface SwallowKitConfig {
  ui?: { models?: Record<string, ModelUIConfig> };
  frontend?: {
    framework?: FrontendFramework;
  };
  database?: {
    connectionString?: string;
    databaseName?: string;
  };
  backend?: {
    language?: BackendLanguage;
  };
  api?: {
    endpoint?: string;
    cors?: {
      origin?: string | string[];
      credentials?: boolean;
    };
  };
  connectors?: Record<string, ConnectorDefinition>;
  auth?: AuthConfig;
  verify?: VerifySettings;
}

// verify コマンドのプロジェクト固有設定
export interface CustomVerifyCheck {
  /** チェック ID (built-in と重複不可)。 */
  id: string;
  title?: string;
  /** プロジェクトルートで実行するシェルコマンド。exit 0 = pass。 */
  command: string;
  /** タイムアウト (ms)。既定 5 分。 */
  timeoutMs?: number;
}

export interface VerifySettings {
  /** プロジェクト固有の追加チェック。デフォルト実行セットに含まれる。 */
  checks?: CustomVerifyCheck[];
}
