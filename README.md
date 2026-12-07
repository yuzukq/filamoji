# フィラもじ (Filamoji)

3D プリンタで作る「縁取り文字」のプレートを、ブラウザだけでデザインして書き出せる Web アプリ。

**https://filamoji.lolipop-now.app/**

![フィラもじの画面](docs/images/overview.png)

<table>
  <tr>
    <td width="50%"><img src="docs/images/oshikatsu.png" alt="推し活のうちわ文字風プレート"></td>
    <td width="50%"><img src="docs/images/groove.png" alt="位置合わせの溝と文字パーツ（分解表示）"></td>
  </tr>
  <tr>
    <td><b>推し活のうちわ文字にも</b><br>記号の挿入・湾曲・段ずらしに対応</td>
    <td><b>単色プリンターでも多色に</b><br>色ごとに STL を書き出し、溝にはめて貼り合わせ</td>
  </tr>
  <tr>
    <td><img src="docs/images/vertical.png" alt="縦書きと文字ごとの色設定"></td>
    <td><img src="docs/images/fonts.png" alt="フォント一覧のプレビュー"></td>
  </tr>
  <tr>
    <td><b>文字ごとに色・大きさ</b><br>縦書き・キーホルダー穴も</td>
    <td><b>Google Fonts から選べる</b><br>入力中の文字でプレビュー</td>
  </tr>
</table>

AMS などの多色印刷向けには、色ごとの部品をまとめた 3MF でも書き出せます。

## 開発

```bash
npm install
npm run dev
npm test
```

`main` に push するとロリポップ！デプロイナウに自動でデプロイされます。
