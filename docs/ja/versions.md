# 対象バージョン

このサイトは SwallowKit **2.x** 安定版（現在は `2.3.0`）の仕様を説明しています。
旧系列の **1.x** とは仕様が異なります。
1.x で作成したプロジェクトに、このサイトの手順をそのまま適用しないでください。

## 2.3.0 の新機能

- 生成された CRUD 画面の文言をアプリ側で管理できます。型付きの `lib/crud-messages.ts` に、項目名・説明・プレースホルダー・enum の表示名・操作・見出し・空表示・読み込み中・削除確認・エラーを記述します。保存値は変わらず、scaffold は辞書を上書きしません。不足している文言は plan に表示します。辞書のないプロジェクトの生成結果は従来と同じです。詳細は [scaffold ガイド](./scaffold-guide.md)を参照してください。
- 標準 CRUD が不要なモデルに `export const scaffold = false` を宣言できます。ルートや生成物の不足として報告されず、scaffold は理由を示して停止します。Cosmos のコンテナーとマイグレーションは引き続き管理されます。
- `.mcp.json` の `args` に SwallowKit のバージョンを直接書くようにしました。親プロセスの環境変数がなくても Claude Code から接続できます。**既存プロジェクトでは `swallowkit configure-mcp` を実行して旧形式から移行してください。** 他の MCP サーバーの設定は保持されます。
- Next.js の `swallowkit dev` で、SWA エミュレーターのポートの `/api/*` が、サインイン中のユーザー情報とともに BFF へ届くようになりました。
- `swallowkit dev` はフロントエンドの起動を最大 300 秒待ち、待っている対象を表示します。フロントエンドのプロセスが終了した場合はすぐにエラーにします。Core Tools が Python のバージョン確認で「Destination is too short」により失敗した場合は、1 回だけ再試行します。

### 2.3.0 で動作が変わる点

- `swallowkit dev` は、モデル解析・Cosmos DB の初期化・シード投入のいずれかに失敗すると、Functions を起動せず終了コード 1 で終了します。以前は、worktree の接尾辞がない DB に接続したまま続行することがありました。`CosmosDBConnection` の形式が不正な場合もエラーになります。
- linked worktree で `CosmosDBConnection` がない場合も、接尾辞付きの DB 名を Functions に渡します。このため、`CosmosDBConnection__accountEndpoint` で接続しているプロジェクトでは、linked worktree での接続先 DB 名が変わります。
- `z.record` など scaffold が対応していない項目は、`dev` のコンテナー作成では警告にとどまります。scaffold と `--mock-connectors` では従来どおりエラーになります。

## 2.2.0 の新機能

- モデル単位の `ui.models.ModelName.basePath` で、生成された Next.js App Router の CRUD を既存レイアウト配下に配置できます。React でも React Router を通じて同じ UI パス・テーマ・遷移設定を利用できます。
- `classNames` で利用側の CSS を適用し、`navigation` で一覧・詳細の戻り先と登録・編集のキャンセル・保存成功後の行き先を設定できます。詳細への遷移に使うレコード ID は URL エンコードされます。BFF・Functions・Cosmos・入力検証・認可の契約は変わりません。
- 既存モデルは標準の `plan scaffold` / `apply scaffold` で移行できます。plan に旧 UI の削除・新規パス・衝突・承認要否を表示し、変更済み・台帳未登録のファイルを保護します。SWA のみの認証では、具体的な子ルールを保ちながら UI の完全一致パスと子ルートを保護します。
- 設定と移行方法は[scaffold ガイド](./scaffold-guide.md#既存アプリのレイアウト・テーマへの統合)、`examples/crud-ui-integration`、`machine inspect capabilities` を参照してください。UI 設定なしのプロジェクトは従来の生成結果と既定動作を維持します。

## 2.1.3 の修正

- Windows では provision の checkpoint に記録されたプロジェクトパスを正規化し、大小文字を区別せずに比較するようにしました。CLI と MCP の作業ディレクトリでドライブ名やディレクトリ名の大小文字が異なっても、同じ checkpoint の確認・再開と新しい provision 計画の作成ができます。別プロジェクトの checkpoint は引き続き拒否します。

## 2.1.2 の修正

- パーティションキーが `/id` 以外のモデルで、Python の更新 API が `KeyError: '_self'`（HTTP 500）で失敗しなくなりました。Cosmos DB Emulator（vNext）のクエリ結果には `_self` が含まれないため、`id` を指定して置き換えるように変更しました。
- パーティションキーが `/id` 以外のモデルで、TypeScript・C#・Python の更新 API は、パーティションキーの値を変える要求を `400` で拒否するようになりました。これまでは、TypeScript では別のパーティションに同じ `id` のアイテムが作成されることがあり、C# と Python では原因の分からないエラーが返っていました。Cosmos DB ではパーティションキーの値を変更できません。値を変えるには、アイテムを削除して作り直してください。既存プロジェクトでは `scaffold` で再生成すると修正が反映されます。

## 2.1.1 の修正

- モデルインフラの plan で、プロジェクト検証が提案する PascalCase のスキーマ名からケバブケースのモデルファイルを解決できるようになりました。
- Next.js の `init` で `shared/dist/**` を ESLint の対象外にしました。既存プロジェクトでは `eslint.config.mjs` の `globalIgnores` に `"shared/dist/**"` を追加すると、コンパイルされた CommonJS 出力を lint の対象外にできます。

## 系列の選び方

| 系列 | npm の指定 | このサイトとの関係 |
| --- | --- | --- |
| 2.x 安定版 | `latest` dist-tag | このサイトの対象です。React + Vite と SWA マネージド Functions BFF を利用できます。 |
| 1.x 旧版 | `1` バージョンセレクター | このサイトの対象外です。使用中のバージョンのドキュメントを確認してください。 |
| 2.x プレリリース | `beta` dist-tag | 今後の 2.x の変更を試す場合に使用します。 |

Next.js は引き続き既定の構成です。既存設定で `frontend.framework` が省略されていても、React に切り替わることはありません。
React を選ぶ場合は、2.x で初期化し、`--frontend react` を指定してください。

## 2.x でプロジェクトを作る

```sh
npx swallowkit init my-app --frontend react --package-manager npm
cd my-app
npx swallowkit --version
```

pnpm を使う場合は、初期化を `pnpm dlx swallowkit init my-app --frontend react --package-manager pnpm` で実行します。
作成したプロジェクト内では `pnpm exec swallowkit ...` を使ってください。
バージョンタグを省略しても npm の安定版を取得します。

同じバージョンで再現する場合は、パッケージセレクター `swallowkit@2.3.0` を明示します。例:

```sh
npx swallowkit@2.3.0 init my-app --frontend react --package-manager npm
```
既存の 1.x プロジェクトへの `init` の再実行は移行手順ではありません。依存関係、設定、生成物の差分を確認し、別の作業ブランチで移行を検証してください。

## 使用中のバージョンを確認する

プロジェクトのルートで `npx swallowkit --version` または `pnpm exec swallowkit --version` を実行してください。
公開済みの系列は `npm view swallowkit dist-tags` で確認できます。
MCP サーバーのバージョンは CLI と異なる場合があるため、[MCP のバージョン選択](./ai-mcp-guide.md#mcp-のバージョン選択)も確認してください。

1.x を使用する場合は、[1.x のドキュメントソース](https://github.com/himanago/swallowkit/tree/maintenance/1.x/docs)を参照してください。
このサイトには、1.x の画面やコマンドとの互換性を保証する説明はありません。
