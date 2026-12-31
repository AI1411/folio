export type FileFormat = "csv" | "tsv" | "pdf" | "markdown" | "xlsx" | "parquet" | "sqlite" | "image" | "text";

export interface FileInfo {
  path: string;
  name: string;
  format: FileFormat;
  size: number;
}

/** Finder や folio コマンドから届く、開く対象 (Rust の cli.rs に対応) */
export interface OpenRequest {
  path: string;
  /** 1 始まりの行番号 */
  line: number | null;
  temporary: boolean;
  /** 標準入力の出力がまだ続いている */
  live?: boolean;
}

// Rust の CsvMeta に対応
export interface CsvMeta {
  total_rows: number;
  columns: number;
  encoding: string;
  delimiter: string;
  headers: string[];
  /** 読めずに除いた行の数など、表と一緒に知らせること */
  note?: string;
}

// Rust の CsvData に対応
export interface CsvData {
  headers: string[];
  rows: string[][];
  meta: CsvMeta;
  /** filter_csv / sort_csv の結果で、各行が元ファイルの何行目 (0 始まりのデータ行) か */
  source_rows?: number[];
}

// Rust の CsvChunk に対応
export interface CsvChunk {
  headers: string[];
  rows: string[][];
  offset: number;
  total_rows: number;
}

/** 表のスクロール位置 (px) */
export interface ScrollPosition {
  top: number;
  left: number;
}

export interface FilterCondition {
  /** 表示用の列名。同じ名前の列があり得るため、列の特定には column_index を使う */
  column: string;
  /** Prefer over `column` name when set (duplicate headers). */
  column_index?: number;
  filter_type:
    | "exact"
    | "not_equal"
    | "empty"
    | "not_empty"
    | "contains"
    | "starts_with"
    | "regex"
    | "gt"
    | "lt"
    | "gte"
    | "lte"
    | "eq_num";
  value: string;
}

// ─── PDF Types ──────────────────────────────────────────────────────────────

// pdf.js 由来の PDF メタデータ / 目次（FE で構築）
export interface PdfInfo {
  page_count: number;
  title: string | null;
  author: string | null;
  subject: string | null;
  creator: string | null;
  producer: string | null;
  creation_date: string | null;
  modification_date: string | null;
  encrypted: boolean;
  outlines: OutlineItem[];
}

// pdf.js outline を正規化した再帰構造
export interface OutlineItem {
  title: string;
  page: number | null; // 0-based page index
  level: number;
  children: OutlineItem[];
}

export type PdfDisplayMode = "single" | "continuous";

// ─── Annotation Types ────────────────────────────────────────────────────────

/** アノテーション矩形（scale=1.0 時の PDF ユニット座標） */
export interface AnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AnnotationColor = "yellow" | "green" | "blue" | "pink";

export interface HighlightAnnotation {
  id: string;
  type: "highlight";
  pageIndex: number; // 0-based
  color: AnnotationColor;
  rects: AnnotationRect[];
  selectedText: string;
  createdAt: string;
}

export interface NoteAnnotation {
  id: string;
  type: "note";
  pageIndex: number; // 0-based
  x: number; // scale=1.0 時の PDF ユニット座標
  y: number;
  content: string;
  createdAt: string;
}

export type Annotation = HighlightAnnotation | NoteAnnotation;

// ─── Markdown Types ───────────────────────────────────────────────────────────

export type ViewMode = "preview" | "source" | "split";

export interface TocItem {
  level: number;   // Heading level 1–6
  text: string;    // Heading text (plain)
  anchor: string;  // Slug ID used as element id
}

export interface MarkdownResult {
  html: string;
  toc: TocItem[];
  frontmatter: Record<string, unknown> | null;
  raw: string;
  /** Detected text encoding (e.g. "UTF-8", "Shift_JIS"). */
  encoding: string;
}

// ─── XLSX Types ───────────────────────────────────────────────────────────────

export interface XlsxSheetMeta {
  name: string;
  index: number;
}

export interface XlsxInfo {
  sheets: XlsxSheetMeta[];
  active_sheet_index: number;
}

export interface XlsxCell {
  value: string;
  raw: string;
  cell_type: "string" | "number" | "integer" | "boolean" | "date" | "empty" | "error";
  format_code: string | null;
}

export interface FreezePane {
  rows: number;
  cols: number;
}

export interface XlsxSheetData {
  name: string;
  rows: XlsxCell[][];
  total_rows: number;
  total_cols: number;
  /** rows の各行の列数。total_cols が上限を超えると切り詰められる。省略時は total_cols */
  loaded_cols?: number;
  /** rows の左上が、シートの何行目の何列目か (0 始まり)。省略時は左上の角 */
  start?: [row: number, col: number];
  freeze_pane: FreezePane;
}

// ─── Error Types ─────────────────────────────────────────────────────────────

export interface AppError {
  code: "io" | "parse" | "not_found" | "unsupported" | "unknown";
  message: string;
}

// ── 画像 (Rust の image_commands.rs に対応) ──────────────────

export interface ImageInfo {
  /** 撮影時の向きを反映した表示上の大きさ */
  width: number;
  height: number;
  format: string;
  frame_count: number;
  has_alpha: boolean;
  has_gps: boolean;
  file_size: number;
}

export type ImageFormatId = "jpeg" | "png" | "heic" | "avif" | "webp" | "tiff" | "gif" | "bmp";

export interface ImageFormatSpec {
  id: ImageFormatId;
  label: string;
  /** 先頭が既定の拡張子 */
  extensions: string[];
  mime: string;
  lossy: boolean;
  alpha: boolean;
  keeps_metadata: boolean;
}

export type ImageResize =
  | { kind: "none" }
  | { kind: "long_edge"; pixels: number }
  | { kind: "percent"; percent: number };

export type ImageMetadataPolicy = "keep" | "strip_location" | "strip_all";

export interface ImageConvertOptions {
  format: ImageFormatId;
  /** 1〜100。非可逆形式でだけ使われる */
  quality: number;
  /** 指定すると、このバイト数以下に収まる最高の品質を探す (足りなければ縮小) */
  target_bytes: number | null;
  resize: ImageResize;
  metadata: ImageMetadataPolicy;
}

export interface ImageEstimate {
  size: number;
  width: number;
  height: number;
  quality: number | null;
  preview: string | null;
}

export interface ImageConverted {
  output_path: string;
  size: number;
  width: number;
  height: number;
  quality: number | null;
}

export interface ImageBatchItem {
  source: string;
  source_size: number;
  output_path: string | null;
  size: number | null;
  error: string | null;
}

export interface ImageBatchProgress {
  done: number;
  total: number;
  item: ImageBatchItem;
}

export interface TextResult {
  text: string;
  encoding: string;
  /** ファイルが上限より大きく、先頭だけを読んだ */
  truncated: boolean;
  size: number;
}

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
  /** このアプリで開ける形式か */
  supported: boolean;
}

export interface DirListing {
  entries: DirEntry[];
  truncated: boolean;
  /** 読む直前の更新日時。分からなければ null */
  modified: number | null;
}

// ─── フォルダ内検索 (Rust の search_commands.rs に対応) ─────────────────────────

export interface SearchFile {
  path: string;
  /** 検索したフォルダからの相対パス */
  relative: string;
  format: FileFormat;
  size: number;
  /** 更新日時 (ミリ秒) */
  modified: number;
}

export interface SearchFileList {
  files: SearchFile[];
  truncated: boolean;
}

/** ⌘P の候補にする、フォルダの中のファイル */
export interface FolderFileList {
  /** フォルダからの相対パス */
  files: string[];
  truncated: boolean;
}

/** 見つかった場所。番号はすべて 0 始まり */
export type HitPlace =
  /** row が null なら CSV の見出し行。sheet は Excel のときだけ入る */
  | { kind: "cell"; row: number | null; col: number; column: string; sheet: string | null }
  /** cols があれば、行全体ではなくその列だけを選ぶ。sheet は Excel のときだけ入る */
  | { kind: "line"; line: number; cols?: [from: number, to: number]; sheet?: string | null }
  | { kind: "page"; pageIndex: number; matchIndexOnPage: number };

export interface SearchHit {
  place: HitPlace;
  before: string;
  matched: string;
  after: string;
}

export interface FileHits {
  hits: SearchHit[];
  truncated: boolean;
}

// ─── SQL (Rust の sql_commands.rs に対応) ─────────────────────────────────────

export interface SqlTable {
  name: string;
  /** SQL にそのまま書ける形 (必要なら "" で囲んである) */
  sql: string;
  path: string;
  /** Excel のシート名か、SQLite の表の名前 */
  sheet: string | null;
}

export interface SqlTables {
  tables: SqlTable[];
  /** 読めなかったファイル */
  errors: { path: string; message: string }[];
}

export interface SqlColumn {
  name: string;
  /** SQL にそのまま書ける形 (必要なら "" で囲んである) */
  sql: string;
  kind: "integer" | "real" | "text" | "mixed";
}

export interface SqlTableInfo {
  columns: SqlColumn[];
  rows: number;
}

export interface SqlResult {
  columns: string[];
  /** NULL は null */
  rows: (string | null)[][];
  /** 上限を超えたので、先頭だけが入っている */
  truncated: boolean;
  elapsed_ms: number;
}

// ─── SQLite (Rust の sqlite_commands.rs に対応) ──────────────────────────────

export interface SqliteTable {
  name: string;
  kind: "table" | "view";
  /** CREATE 文 */
  definition: string | null;
}

export interface SqliteSort {
  column: string;
  descending: boolean;
}

export interface SqliteFilter {
  query: string;
  useRegex: boolean;
  caseSensitive: boolean;
}

export interface SqliteRows {
  columns: string[];
  /** NULL は null */
  rows: (string | null)[][];
}

// ─── 数字の逆引き (Rust の trace_commands.rs に対応) ──────────────────────────

export interface TraceCondition {
  column: string;
  value: string;
  /** 選んだ数字の前後の文に出てくる */
  mentioned: boolean;
}

export interface TraceCandidate {
  table: string;
  path: string;
  sheet: string | null;
  /** 合計した列。件数なら null */
  sum_column: string | null;
  conditions: TraceCondition[];
  value: number;
  rows: number;
  rounding: "exact" | "nearest" | "down" | "up";
  sql: string;
  rows_sql: string;
  /** rows_sql の最初の列が、元の行番号 (1 始まり) か */
  has_row_number: boolean;
}

export interface TraceResult {
  /** 最初の候補が、偶然の一致とは考えにくい */
  likely: boolean;
  candidates: TraceCandidate[];
  /** 調べられなかったファイルや表 */
  errors: { path: string; message: string }[];
}

// ─── 差分 (Rust の diff_commands.rs に対応) ──────────────────────────────────

/** 比べる相手 (変わる前) */
export type DiffBase = { kind: "commit" } | { kind: "file"; path: string };

/** 左右に並べる 1 行。行番号は 1 始まり */
export interface DiffLine {
  left: number | null;
  right: number | null;
  /** 変わっていない行と、増えた行には無い */
  before?: string;
  after: string | null;
  same: boolean;
}

export type ChangeKind = "same" | "added" | "removed" | "changed";

export interface TableDiff {
  columns: { name: string; change: ChangeKind }[];
  key_choices: string[];
  /** null なら、行の並びで対応させた */
  key: string | null;
  key_repeats: boolean;
  added: number;
  removed: number;
  changed: number;
  same: number;
  /** 変わった行だけ。多すぎるときは先頭だけが入る */
  rows: { change: ChangeKind; number: number; cells: { value: string; before?: string }[] }[];
}

/** 変更を見る範囲 (Rust の git_changes.rs に対応) */
export type ReviewScope =
  | { kind: "working" }
  /** 元のブランチから分かれた後の変更。base が null なら、元のブランチを自動で選ぶ */
  | { kind: "branch"; base: string | null }
  | { kind: "commit"; id: string; short: string; subject: string; is_merge: boolean };

export interface CommitInfo {
  id: string;
  short: string;
  subject: string;
  author: string;
  /** UNIX 時刻 (秒) */
  time: number;
  is_merge: boolean;
}

export interface Revisions {
  branches: string[];
  /** 自動で選んだ、元のブランチ */
  default_branch: string | null;
  /** 新しい順 */
  commits: CommitInfo[];
}

/** 変更の種類。untracked は、まだ Git に加えていないファイル */
export type FileChange = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface ChangedFile {
  /** 開いているフォルダからの相対パス */
  path: string;
  /** 名前が変わったときの、変わる前の相対パス */
  from: string | null;
  change: FileChange;
  /** 増減の行数。文字のファイルでなければ null */
  added: number | null;
  removed: number | null;
  /** 変わる前と後の中身を表す文字。同じ変更なら、どの範囲で見ても同じになる */
  id: string;
}

export interface ChangeList {
  /** 比べる相手のコミットの短い名前。まだコミットが無いときと、最初のコミットを見るときは null */
  commit: string | null;
  /** 比べた、元のブランチの名前 */
  branch: string | null;
  files: ChangedFile[];
  truncated: boolean;
}

export type DiffResult =
  | { kind: "text"; base: string; lines: DiffLine[] }
  | { kind: "table"; base: string; table: TableDiff };

/** 列 1 つの要約 (src-tauri/src/column_profile.rs の Profile) */
export interface ColumnProfile {
  /** 何列目か (0 始まり) */
  index: number;
  kind: "number" | "date" | "text" | "empty";
  blank: number;
  distinct: number;
  /** 種類が多すぎて、distinct より多いことしか分からない */
  distinct_capped: boolean;
  /** ファイルに書かれたままの値 */
  min: string | null;
  max: string | null;
  mean: number | null;
  /** from と to が同じなら、その値だけの棒 */
  bins: { from: number; to: number; count: number }[];
  /** 2 回以上出てくる値。多い順 */
  top: { value: string; count: number }[];
  /** 数値の列に混ざっている、数値でない値の数と例 */
  odd: number;
  odd_values: { value: string; count: number }[];
  /** 前後に空白のある値の数 */
  padded: number;
}

export interface Profiles {
  rows: number;
  columns: ColumnProfile[];
  elapsed_ms: number;
}

/** Parquet の列や圧縮方式 (src-tauri/src/parquet_table.rs の ParquetInfo) */
export interface ParquetInfo {
  rows: number;
  row_groups: number;
  created_by: string | null;
  columns: {
    name: string;
    type: string;
    nullable: boolean;
    compression: string;
    compressed: number;
    uncompressed: number;
  }[];
}
