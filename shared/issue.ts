// An issue id written in upper case, e.g. "ABC-12 fix tax". Lower case words like "utf-8" are not issues.
const TITLE_ISSUE = /(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{1,9}-\d+)(?![A-Za-z0-9])/;

export interface TitleIssue {
  id: string;
  start: number;
  end: number;
}

/** Where the title names an issue: the known issue of the card first, else the first upper case id. */
export function titleIssue(title: string, known?: string | null): TitleIssue | null {
  if (known) {
    const at = title.toUpperCase().indexOf(known.toUpperCase());
    const before = at > 0 ? title[at - 1] : '';
    const after = title[at + known.length] ?? '';
    if (at >= 0 && !/[A-Za-z0-9-]/.test(before) && !/[A-Za-z0-9]/.test(after)) return { id: known.toUpperCase(), start: at, end: at + known.length };
  }
  const m = TITLE_ISSUE.exec(title);
  return m ? { id: m[1], start: m.index, end: m.index + m[1].length } : null;
}

/** Link to an issue in the tracker at `base`. Null without a base: the id stays plain text. */
export function issueUrl(base: string, id: string): string | null {
  if (!base.trim()) return null;
  return `${base.replace(/\/+$/, '')}/issue/${encodeURIComponent(id)}`;
}
