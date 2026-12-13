# 2 人 × 2 タブ

1 人が書いた値が、許された人の全タブに再読み込みなしで届くことを確認します。拒否された人には画面にも応答にも届かないことも確認します。`revoke` を書くと、続けて、タブを開いたままの人の権限を取り消し、それ以降の値が届かず書き込みも通らないことを確認します。

## Sub-features

- `deliver`: 書いた人の別タブと、ほかの許された人の 2 タブに届く。
- `no-reload`: 届いたタブは再読み込みしていない。
- `each-writer`: writers の全員が順に書き、それぞれが届く。
- `denied-screen`: 拒否された人の 2 タブの画面に値が出ない。
- `denied-wire`: 拒否された人のコンテキストが受け取った応答の本文と、新しく取得したページの HTML に値が無い。
- `restore`: 最初の値に戻す。
- `revoke`: `by` が `revoke.path` の画面で `steps` を操作して `user` の権限を取り消す。`user` が開いたままの 2 タブに、ほかの書ける人が書いた値が届かない（`to` が `reader` なら届き続ける）。`user` の開いたタブからの書き込みと、取り消す前に記録した `user` 自身の書き込みの送り直しが、ほかの人に届かない。最後に `restore` を操作して戻す。

## How to get to it (user POV)

- サインインのボタンを押してから、`path` のページを 2 つのタブで開く。
- 書く人は 1 つ目のタブで `write` の要素を操作する。

## Driving it with atemplate

Preconditions: `atemplate launch --fresh` 済み。`.atemplate/verify.json` の `users` と `twoUsers` がある。

```json
{
  "users": {
    "alice": { "path": "/", "button": "Alice としてサインイン" },
    "dave": { "storageState": ".atemplate/users/dave.json" }
  },
  "twoUsers": [
    {
      "id": "todo-title",
      "path": "/projects/p1?filter=all&todo=t1",
      "writers": ["alice", "bob"],
      "readers": [],
      "denied": ["carol"],
      "write": { "role": "textbox", "name": "タイトル", "action": "fill", "value": "{value}" },
      "timeoutMs": 15000
    }
  ]
}
```

- 自前のサインインのアプリは `storageState`（Playwright の保存したクッキー）を使います。パスは `.atemplate/` の親からの相対です。
- `{value}` は書くたびに一意の文字列に置き換わります。`action` は `fill` だけです。一意な文字列が届いたかで確かめるためです。選択欄で書く値（状態や種別）の権限は matrix の `select` で確かめます。
- writers と readers は合わせて 2 人以上にします。1 人では届いたことの証拠になりません。

権限の取り消し（メンバーを外す、編集権限を外す）があるアプリは、そのページのシナリオに `revoke` を足します。ブラウザの操作のコードを自分で書きません。

```json
"revoke": {
  "user": "bob",
  "by": "alice",
  "to": "denied",
  "path": "/projects/p1/members",
  "steps": [{ "role": "button", "name": "bob を外す" }],
  "restore": [
    { "role": "textbox", "name": "追加する利用者 ID", "action": "fill", "value": "bob" },
    { "role": "combobox", "name": "追加するメンバーの役割", "action": "select", "value": "editor" },
    { "role": "button", "name": "メンバーを追加" }
  ]
}
```

- `to` は `denied`（何も届かない）か `reader`（読めるが書けない。編集権限だけを外すとき）です。`reader` のときは `user` を writers に入れます。
- `steps` と `restore` の `action` は `click`（既定）`fill` `select` `check` `uncheck` です。`fill` と `select` は `value` に入れる値を書きます。
- `user` 以外の writers が 1 人以上要ります。その人が取り消した後に書いた値で、届くかを確かめます。

- 実行: `atemplate verify two-users --app <アプリ>` → 各タブの行が `ok` で終了コード 0。
- 1 つだけ: `--only todo-title`。
- 機械で読む: `--json`。

## Gotchas

- 最初のページ表示はコンパイルで遅いです。launch が待つので、launch を飛ばして `--url` だけで始めるとタイムアウトしやすくなります。
- 拒否された人が公開ページで同じ値を正当に見られることがあります。fixture では公開ボードが todo のタイトルを誰にでも見せます。`path` は権限で守られたページにします。
- revoke の「送り直しの確認」が FAIL のときは、取り消した後の書き込みを確かめられていません。取り消す前に `user` 自身の書き込みを送り直して届かなかったという意味です。`write` の要素が書き込みのリクエストを出しているかを証拠の `result.json` で確かめます。
- 取り消した後の送り直しが FORBIDDEN でなく TARGET_CHANGED で断られることがあります。取り消しで画面の部品が描き直され、書き込みの対象が変わったためで、権限の判断を使い回す不具合があれば送り直しは通ります（template の CI で確認）。
- 届かないことは画面と、ストリームでない応答の本文で確かめます。イベントのストリームの中身は記録しません。
- fixture に不具合を入れるには `src/permissions.ts` の `if (!owner && membership === undefined) forbidden();` を消します。carol の行が FAIL になります。
