// The question bank as the server sees it: enough to check what a client sends
// (question ids, image ids, answer letters) and to grade it again on our side.
// The client's own "ok" and score are never trusted.

export type Question = { id: string; img: string; th: string; ok: string[]; letters: string[]; q: string; qb?: string };
export type Theme = { code: string; label: string; per_exam: number };
export type Bank = { v: string; themes: Theme[]; byId: Map<string, Question> };

export async function loadBank(path: string): Promise<Bank> {
  const raw = (await Bun.file(path).json()) as {
    v: string;
    themes: Theme[];
    questions: { id: string; img: string; th: string; ok: string[]; ans: [string, string][]; q: string; qb?: string }[];
  };
  const byId = new Map<string, Question>();
  for (const q of raw.questions) {
    byId.set(q.id, { id: q.id, img: q.img, th: q.th, ok: q.ok, letters: q.ans.map((a) => a[0]), q: q.q, qb: q.qb });
  }
  return { v: raw.v, themes: raw.themes, byId };
}

/** Right only when the ticked letters are exactly the right ones (same rule as public/core.js). */
export function grade(q: Question, sel: string[]): boolean {
  return sel.length === q.ok.length && q.ok.every((l) => sel.includes(l));
}
