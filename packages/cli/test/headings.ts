/** GitHub's anchor of each heading of a markdown document, with the heading's level, by where it starts. */
export function headingsOf(markdown: string): { anchor: string; level: number; at: number }[] {
  const seen = new Map<string, number>();
  const unfenced = markdown.replace(/```[\s\S]*?```/g, (block) => ' '.repeat(block.length));
  return [...unfenced.matchAll(/^(#{1,6}) (.+)$/gm)].map((match) => {
    const base = match[2]!
      .replace(/`/g, '')
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .toLowerCase()
      .replace(/ /g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { anchor: count ? `${base}-${count}` : base, level: match[1]!.length, at: match.index };
  });
}
