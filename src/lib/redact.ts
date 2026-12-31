import type { CopyTable } from "./rowFormats";

export type SecretKind = "PRIVATE_KEY" | "JWT" | "API_KEY" | "TOKEN" | "PASSWORD" | "SECRET" | "EMAIL";

const KIND_LABEL: Record<SecretKind, string> = {
  PRIVATE_KEY: "秘密鍵",
  JWT: "JWT",
  API_KEY: "API キー",
  TOKEN: "トークン",
  PASSWORD: "パスワード",
  SECRET: "秘密の値",
  EMAIL: "メールアドレス",
};

const PRIVATE_KEY =
  // 終わりの行まで選んでいなくても、残りをすべて伏せる
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[^]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;
const JWT = /\beyJ[\w-]{5,}(?:\.[\w-]*){2,4}/g;

/** 発行元ごとに形の決まったキー */
const API_KEY = new RegExp(
  "(?<![A-Za-z0-9_])(?:" +
    [
      "(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])", // AWS
      String.raw`gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,}`, // GitHub
      String.raw`glpat-[\w-]{20,}`, // GitLab
      String.raw`xox[abeoprs]-[\w-]{10,}|xapp-[\w-]{10,}`, // Slack
      String.raw`https://hooks\.slack\.com/services/[\w/]+`,
      String.raw`sk-[\w-]{20,}`, // OpenAI、Anthropic
      String.raw`(?:sk|rk|pk)_(?:live|test)_\w{10,}|whsec_\w{16,}`, // Stripe
      String.raw`AIza[\w-]{35}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}`, // Google
      String.raw`npm_[A-Za-z0-9]{30,}|pypi-[\w-]{40,}|hf_[A-Za-z0-9]{30,}`,
      String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`, // SendGrid
      String.raw`ntn_[A-Za-z0-9]{30,}|lin_api_[A-Za-z0-9]{30,}|do[opr]_v1_[a-f0-9]{64}|shp(?:at|ca|pa|ss)_[a-f0-9]{32}`,
    ].join("|") +
    ")",
  "g"
);

const QUOTE = String.raw`\\*["'` + "`]";
const AUTHORIZATION = new RegExp(
  String.raw`(\bauthorization(?:${QUOTE})?\s*[:=]\s*(?:${QUOTE})?)` +
    // Digest と AWS の署名は、項目が行の終わりまで並ぶ
    String.raw`(?:((?:Digest|AWS4-[\w-]+)\s[^\r\n]*)|((?:(?:Bearer|Basic|Token|ApiKey|Negotiate)\s+)?)([^\s"'\\,;` +
    "`]+))",
  "gi"
);
const BEARER = /(\bBearer\s+)([\w.~+/=-]{16,})/g;
/** URL に書かれたパスワード */
const URL_PASSWORD = /((?<![\w+.-])[a-z][\w+.-]{0,20}:\/\/[^\s:/@"']{0,200}:)([^\s@/"']+)(?=@)/gi;

/** 名前の終わりがこの語なら、値は秘密とみなす。max_tokens や token_count は当たらない */
const SECRET_NAME =
  "(?:password|passwd|passphrase|pwd|パスワード|secret|token|credentials?|(?:api|access|private|secret|account|encryption|signing)[_-]?key(?:[_-]?id)?|client[_-]?secret)";
const ASSIGNMENT = new RegExp(
  String.raw`(${SECRET_NAME}(?:${QUOTE})?\s*(?:=>|[:=])\s*|--${SECRET_NAME}\s+)` +
    // 引用符で囲まれた値か、囲まれていない 1 語
    String.raw`(?:(${QUOTE})((?:(?!\2)(?:\\.|.))+)|([^\s"'&\\` + "`]+))",
  "gi"
);
const XML_VALUE = new RegExp(String.raw`(<(?:[\w.:-]{0,60})${SECRET_NAME}>)([^<]+)(?=</)`, "gi");
const SECRET_COLUMN = new RegExp(`${SECRET_NAME}$`, "i");

const EMAIL = /(?<![\w.+-])[A-Za-z0-9_.+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}(?![\w-])/g;
/** git@github.com:a/b と、icon@2x.png のようなファイル名 */
const NOT_EMAIL = /^git@|\.(?:png|jpe?g|gif|webp|svg|css|js|ts)$/i;

const MARKER = /\[(?:PRIVATE_KEY|JWT|API_KEY|TOKEN|PASSWORD|SECRET|EMAIL)_\d+\]/;
/** 値が書かれていないことや、別の場所から読むことを表すもの。型の名前も含む */
const PLACEHOLDER =
  /^(?:true|false|null|none|nil|undefined|string|number|boolean|str|int|bool|required|optional|\*+|x+|\.{3}|-+|<.*>|\$\w+|\$[{(].*|\{\{.*|%\w+%|(?:process|os|this|self|import|env|config|settings)\..*|[\w.]+\(.*)$/i;

function kindOfName(name: string): SecretKind {
  if (/pass|pwd|パスワード/i.test(name)) return "PASSWORD";
  if (/token/i.test(name)) return "TOKEN";
  return /key/i.test(name) ? "API_KEY" : "SECRET";
}

/** 秘密の値を印に置き換える。同じものを使い続ける間は、同じ値に同じ印を付ける */
export class Redactor {
  private readonly markers = new Map<string, string>();
  private readonly numbers = new Map<SecretKind, number>();
  private readonly counts = new Map<SecretKind, number>();

  private mark(kind: SecretKind, value: string): string {
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
    let marker = this.markers.get(value);
    if (!marker) {
      const number = (this.numbers.get(kind) ?? 0) + 1;
      this.numbers.set(kind, number);
      marker = `[${kind}_${number}]`;
      this.markers.set(value, marker);
    }
    return marker;
  }

  /** 秘密を表す名前の付いた値 */
  named(name: string, value: string): string {
    const text = value.trim();
    if (text === "" || PLACEHOLDER.test(text) || MARKER.test(text)) return this.text(value);
    return this.mark(kindOfName(name), text);
  }

  text(text: string): string {
    const whole = (kind: SecretKind) => (value: string) => this.mark(kind, value);
    const after = (kind: SecretKind) => (all: string, head: string, value: string) =>
      MARKER.test(value) || PLACEHOLDER.test(value) ? all : head + this.mark(kind, value);
    const redacted = text
      .replace(PRIVATE_KEY, whole("PRIVATE_KEY"))
      .replace(JWT, whole("JWT"))
      .replace(API_KEY, whole("API_KEY"))
      .replace(AUTHORIZATION, (all: string, head: string, line: string | undefined, scheme = "", value = "") =>
        line ? head + this.mark("TOKEN", line) : after("TOKEN")(all, head + scheme, value)
      )
      .replace(BEARER, after("TOKEN"))
      .replace(URL_PASSWORD, after("PASSWORD"))
      .replace(XML_VALUE, (all: string, head: string, value: string) =>
        PLACEHOLDER.test(value) || MARKER.test(value) ? all : head + this.mark(kindOfName(head), value)
      )
      .replace(ASSIGNMENT, (all: string, head: string, quote: string | undefined, quoted: string | undefined, bare: string | undefined, at: number, source: string) => {
        if (quote !== undefined && quoted !== undefined) {
          return PLACEHOLDER.test(quoted) || MARKER.test(quoted) ? all : head + quote + this.mark(kindOfName(head), quoted);
        }
        const value = bare!.replace(/[,;)}\]]+$/, "");
        if (value === "" || PLACEHOLDER.test(value) || MARKER.test(bare!)) return all;
        // 「invalid token: expected a string」のような文の続きは、値ではない
        const rest = source.slice(at + all.length, at + all.length + 80).split("\n")[0].trim();
        if (/:\s*$/.test(head) && /^[A-Za-z]+$/.test(value) && /^[A-Za-z]/.test(rest)) return all;
        return head + this.mark(kindOfName(head), value) + bare!.slice(value.length);
      })
      .replace(EMAIL, (value) => (NOT_EMAIL.test(value) ? value : this.mark("EMAIL", value)));
    return this.repeated(redacted);
  }

  /** 名前と一緒に書かれていた値が、名前の無い所にも出てきたら、同じ印にする */
  private repeated(text: string): string {
    let result = text;
    for (const [value, marker] of this.markers) {
      if (value.length < 8 || !/\d/.test(value) || !result.includes(value)) continue;
      const kind = marker.slice(1, marker.lastIndexOf("_")) as SecretKind;
      const pattern = new RegExp(`(?<!\\w)${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`, "g");
      result = result.replace(pattern, () => this.mark(kind, value));
    }
    return result;
  }

  table(table: CopyTable): CopyTable {
    const secret = table.columns.map((name) => SECRET_COLUMN.test(name.trim()));
    return {
      ...table,
      rows: table.rows.map((row) =>
        row.map((cell, c) => {
          const text = secret[c] ? this.named(table.columns[c], cell.text) : this.text(cell.text);
          return text === cell.text ? cell : { text, value: { kind: "string", text } };
        })
      ),
    };
  }

  /** 列名と値だけの表。空の値は null のままにする */
  rows(columns: string[], rows: (string | null)[][]): (string | null)[][] {
    const secret = columns.map((name) => SECRET_COLUMN.test(name.trim()));
    return rows.map((row) =>
      row.map((cell, c) => (cell === null ? null : secret[c] ? this.named(columns[c], cell) : this.text(cell)))
    );
  }

  /** 「API キー 2 件、メールアドレス 1 件」。何も伏せていなければ null */
  summary(): string | null {
    const found = (Object.keys(KIND_LABEL) as SecretKind[]).flatMap((kind) => {
      const count = this.counts.get(kind);
      return count ? [`${KIND_LABEL[kind]} ${count.toLocaleString()} 件`] : [];
    });
    return found.length > 0 ? found.join("、") : null;
  }

  /** コピーした後の知らせ。見つけられない秘密もあることを必ず書く */
  message(): string {
    const summary = this.summary();
    return summary
      ? `${summary}を伏せてコピーしました。見つけられないものもあるので、貼り付ける前に確かめてください`
      : "伏せるものは見つからず、そのままコピーしました。見つけられないものもあるので、貼り付ける前に確かめてください";
  }
}
