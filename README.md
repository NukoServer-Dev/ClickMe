# ClickMe

Webサイトに設置できるクリックカウントボタンを作成できる、Bun + TypeScript 製のシンプルなWebアプリです。  
ボタンの設定から埋め込み用HTMLタグの生成、クリック数の記録、同一IP制限、リダイレクトまでを1つのサーバーで扱えます。

## 機能

- **埋め込み用HTMLタグの自動生成**（scriptタグ方式 / iframe方式 / リンク方式）
- **クリック数のカウント**（SQLiteに永続化）
- **同一IPの制限を選択可能**
  - 1回だけカウント
  - 何回でもカウント
- **クリック後のリダイレクトURL**を設定可能
- **テストページ**（`/test.html`）で動作確認
- **本番運用を意識した実装**
  - SQLite WALモード + busy_timeout
  - トランザクションによるカウント処理
  - 1回制限時は `INSERT ... WHERE NOT EXISTS` で競合を抑制
  - 入力バリデーション（URL形式・長さ制限）
  - 逆プロキシ配下向けの `X-Forwarded-For` / `X-Real-IP` 対応
  - 埋め込み用エンドポイントにCORSヘッダー付与

## 技術スタック

- [Bun](https://bun.sh/)（ランタイム / HTTPサーバー）
- TypeScript
- SQLite（`bun:sqlite`）
- フレームワークなし（静的HTML + バニラJS）

## セットアップ

### 1. 依存関係のインストール

```bash
bun install
```

### 2. 環境変数（任意）

`.env` を作成して設定できます。

```env
PORT=3000
HOST=0.0.0.0
# 公開URLを固定したい場合（リバースプロキシ配下などで推奨）
BASE_URL=https://example.com
# DBファイルの保存先（永続ディスクを指定推奨）
DB_PATH=./data/clickme.db
```

- `PORT`: 待ち受けポート（デフォルト: `3000`）
- `HOST`: バインド先（デフォルト: `0.0.0.0`）
- `BASE_URL`: 埋め込みタグに埋め込むベースURL。未指定時はリクエストのHostから自動判定
- `DB_PATH`: SQLite DBファイルのパス（デフォルト: `data.db`）

### 3. 起動

```bash
bun run start
```

ブラウザで `http://localhost:3000` を開きます。

## 使い方

1. トップページでボタン名・表示テキスト・制限・リダイレクトURLを設定
2. 「ボタンを作成する」を押す
3. 生成された埋め込み用HTMLタグを自分のサイトに貼り付ける
4. `/test.html` で動作確認する

## 埋め込み方式

### 1) scriptタグ方式（推奨）
生成されたコードを貼り付けると、Shadow DOM内にボタンが描画されます。サイト側のCSSの影響を受けにくい方式です。

```html
<div class="clickme-btn" data-clickme-id="XXXXXXXXXXXX" data-clickme-src="https://your-domain.example"></div>
<script async src="https://your-domain.example/api/buttons/XXXXXXXXXXXX/embed.js"></script>
```

### 2) iframe方式
CSS干渉を完全に避けたい場合に便利です。

```html
<iframe src="https://your-domain.example/embed/XXXXXXXXXXXX" style="border:0;width:220px;height:60px;overflow:hidden;" title="ClickMe button"></iframe>
```

### 3) リンク方式
JavaScriptを使わず、クリックでカウント用エンドポイントへ遷移させる簡易方式です（見た目は自分で調整）。

```html
<a href="https://your-domain.example/c/XXXXXXXXXXXX">Click!</a>
```

## API（概要）

- `POST /api/buttons` - ボタン作成
- `GET /api/buttons` - ボタン一覧取得
- `GET /api/buttons/:id` - ボタン詳細取得
- `GET /api/buttons/:id/count` - クリック数取得
- `GET /api/buttons/:id/embed.js` - 埋め込み用スクリプト
- `POST /api/click/:id` - クリックを記録（JSONで結果を返す）
- `GET /c/:id` - クリックを記録してリダイレクト（リンク/直接アクセス用）
- `GET /embed/:id` - iframe埋め込み用ページ
- `GET /test.html` - テストページ

### 作成リクエスト例

```bash
curl -X POST http://localhost:3000/api/buttons \
  -H "Content-Type: application/json" \
  -d '{
    "name": "トップページのいいね",
    "label": "いいね！",
    "allowMultiple": false,
    "redirectUrl": "https://example.com/thanks"
  }'
```

## 本番運用メモ

- **DBの永続化**: `DB_PATH` を永続ディスク上に設定してください（コンテナ運用時はボリュームをマウント）。
- **リバースプロキシ**: Nginx/Caddy等の背後で運用する場合、`X-Forwarded-For`（または `X-Real-IP`）がアプリに渡るように設定してください。IP制限はこの値を利用します。
- **BASE_URL**: 公開URLが固定なら `BASE_URL` を設定すると、埋め込みタグのURLが安定します。
- **HTTPS**: 公開サイトに埋め込む場合はHTTPSで運用してください（混在コンテンツ回避）。
- **バックアップ**: SQLiteのDBファイル（`DB_PATH`）を定期バックアップしてください。
- **制限事項**: IP判定はNAT/共有IP/VPN環境の影響を受けます。厳密な不正防止が必要な場合は認証や追加のレート制限を組み合わせてください。

## 開発

```bash
# 型チェック
bun run typecheck

# 起動
bun run start
```

## ライセンス

`LICENSE` を参照してください。
