# フィラもじ (Filamoji)

3D プリンタ用の「縁取り＋文字」のプレートをブラウザで作る静的 Web アプリ。ネームプレートのほか、推し活の「こっち見て♡」のようなうちわ文字風のプレートにも使える。

- Google Fonts から自由にフォントを選択（入力した文字だけを取得）。フォントにない文字は Noto Sans JP / Noto Sans Symbols 2 / Noto Emoji で補う
- 1〜2 段のテキスト、横書き・縦書き、湾曲、文字ごとの色・大きさ・位置
- 書き出し
  - **まとめて（3MF）**: 色ごとの部品を 1 つの造形物にまとめる。AMS などの多色印刷向け
  - **色ごと（STL, zip）**: 色ごとに別々の STL。文字パーツは底面を z=0 に下ろしてある
- **位置合わせの溝**: 下地に文字の形の溝を掘り、別々に印刷した文字パーツをはめ込んで接着できる。色の境目にもすき間を空ける

## 開発

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 形状生成のテスト（閉じた立体になっているか等）
npm run build    # dist/ に静的ファイルを出力
```

## 構成

| パス | 役割 |
| --- | --- |
| `src/core/layout.ts` | フォント → 文字の輪郭（配置・縦書き・湾曲） |
| `src/core/plate.ts` | 2D の形状（縁取り・溝・キーホルダー穴・色ごとの分割） |
| `src/core/mesh.ts` | 2D → 3D メッシュ（三角形分割は cdt2d） |
| `src/core/export.ts` | STL / 3MF の書き出し |
| `src/fonts.ts` | Google Fonts の取得と WOFF2 の展開 |
| `src/main.ts` / `src/viewer.ts` | UI と 3D ビュー |

`src/core` は DOM に依存しないので Node のテストから直接呼べる。

## デプロイ（ロリポップ！デプロイナウ）

静的サイト（`static`）はアップロードしたフォルダがそのまま公開されるので、手元でビルドした `dist` をデプロイする。

```bash
npm run build
lolipop deploy --dir dist --name filamoji --framework static
```
