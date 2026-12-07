/**
 * Language-agnostic suppression directive helpers (spec/suppressions.md).
 * Inserts or extends `nomos-disable-next-line <ruleId>` using the comment syntax supplied by VS Code's language
 * configuration — no language names or file extensions are hardcoded here.
 */

export interface CommentSyntax {
  line?: string;
  block?: [string, string];
}

export interface SuppressionEdit {
  /** 0-based line index to replace (when extending an existing directive) or insert before. */
  line: number;
  /** True to replace `line` in place; false to insert a new line before `line`. */
  replace: boolean;
  /** The text to insert or replace the line with (without trailing newline when `replace` is true). */
  text: string;
}

const DisableNextLine = /\bnomos-disable-next-line\b/i;

/** Formats a comment containing `body` with the given indentation and comment syntax. */
export function formatComment(indent: string, body: string, syntax: CommentSyntax): string {
  if (syntax.line) return `${indent}${syntax.line} ${body}`;
  if (syntax.block) return `${indent}${syntax.block[0]} ${body} ${syntax.block[1]}`;
  return `${indent}// ${body}`;
}

/**
 * Infers a fallback line comment prefix from existing comments in the file when VS Code has no language configuration
 * for the document's language id.
 */
export function inferCommentSyntax(lines: readonly string[]): CommentSyntax {
  let slash = 0;
  let hash = 0;
  let dash = 0;
  const limit = Math.min(lines.length, 80);
  for (let i = 0; i < limit; i++) {
    const trimmed = lines[i].trimStart();
    if (trimmed.startsWith("//")) slash++;
    else if (trimmed.startsWith("#") && !trimmed.startsWith("#!")) hash++;
    else if (trimmed.startsWith("--")) dash++;
  }
  if (hash > slash && hash >= dash) return { line: "#" };
  if (dash > slash && dash > hash) return { line: "--" };
  return { line: "//" };
}

/**
 * Computes the edit to suppress `ruleId` on 0-based `targetLine` via `nomos-disable-next-line <ruleId>`
 * (spec/suppressions.md). If the immediately preceding line already contains a `nomos-disable-next-line` directive,
 * appends `ruleId` to it (before any `--` explanation or closing block comment) instead of adding a duplicate comment.
 */
export function planDisableNextLine(
  lines: readonly string[],
  targetLine: number,
  ruleId: string,
  syntax: CommentSyntax,
): SuppressionEdit | undefined {
  if (!ruleId || targetLine < 0 || targetLine >= lines.length) return undefined;
  const previousIndex = targetLine - 1;
  if (previousIndex >= 0) {
    const prev = lines[previousIndex];
    const match = DisableNextLine.exec(prev);
    if (match) {
      const afterDirective = prev.slice(match.index + match[0].length);
      const existing = new RegExp(`(^|[\\s,])${ruleId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s,])`, "i");
      if (existing.test(afterDirective)) return undefined;
      const reasonAt = afterDirective.indexOf("--");
      const blockClose = syntax.block ? afterDirective.indexOf(syntax.block[1]) : -1;
      const cutCandidates = [reasonAt, blockClose].filter((i) => i >= 0);
      const cutOffset = cutCandidates.length ? Math.min(...cutCandidates) : afterDirective.length;
      const splitAt = match.index + match[0].length + cutOffset;
      const left = prev.slice(0, splitAt).trimEnd();
      const right = prev.slice(splitAt);
      const spacer = right && !right.startsWith(" ") ? " " : "";
      return { line: previousIndex, replace: true, text: `${left} ${ruleId}${spacer}${right}` };
    }
  }
  const indent = /^[\t ]*/.exec(lines[targetLine])?.[0] ?? "";
  return {
    line: targetLine,
    replace: false,
    text: formatComment(indent, `nomos-disable-next-line ${ruleId}`, syntax) + "\n",
  };
}
