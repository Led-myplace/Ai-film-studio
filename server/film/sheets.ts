/**
 * Visual reference sheets generated from a character's identity record: front / three-quarter /
 * profile turnaround, an expression row, and the costume swatches. Always available (pure SVG);
 * a GPU image model can later replace the drawings with generated images of the same record.
 */
import type { CharacterIdentity, Costume, Emotion } from './types.ts';

function esc(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const FACE: Partial<Record<Emotion, { brow: number; mouth: string }>> = {
  neutral: { brow: 0, mouth: 'M-8 10 L8 10' },
  happy: { brow: -2, mouth: 'M-9 8 Q0 17 9 8' },
  sad: { brow: 3, mouth: 'M-8 13 Q0 6 8 13' },
  angry: { brow: 4, mouth: 'M-8 11 L8 11' },
  shocked: { brow: -5, mouth: 'M-4 9 a4 5 0 1 0 8 0 a4 5 0 1 0 -8 0' },
  afraid: { brow: -3, mouth: 'M-8 11 Q0 7 8 11' },
};

function head(x: number, y: number, id: CharacterIdentity, e: Emotion, turn: 0 | 1 | 2) {
  const f = FACE[e] ?? FACE.neutral!;
  const eyeY = y - 4;
  const eyes = turn === 2 ? `<circle cx="${x + 8}" cy="${eyeY}" r="2.2" fill="#111"/>` : `<circle cx="${x - 7 + turn * 4}" cy="${eyeY}" r="2.2" fill="#111"/><circle cx="${x + 7 + turn * 4}" cy="${eyeY}" r="2.2" fill="#111"/>`;
  const brows = turn === 2 ? `<line x1="${x + 4}" y1="${eyeY - 6 - f.brow}" x2="${x + 12}" y2="${eyeY - 6 + f.brow}" stroke="#111" stroke-width="2"/>`
    : `<line x1="${x - 11 + turn * 4}" y1="${eyeY - 6 + f.brow}" x2="${x - 3 + turn * 4}" y2="${eyeY - 6 - f.brow}" stroke="#111" stroke-width="2"/><line x1="${x + 3 + turn * 4}" y1="${eyeY - 6 - f.brow}" x2="${x + 11 + turn * 4}" y2="${eyeY - 6 + f.brow}" stroke="#111" stroke-width="2"/>`;
  return `<ellipse cx="${x}" cy="${y}" rx="${turn === 2 ? 17 : 20}" ry="24" fill="${esc(id.skinTone)}"/>`
    + `<path d="M${x - 21} ${y - 4} Q${x} ${y - 38} ${x + 21} ${y - 4} Q${x} ${y - 22} ${x - 21} ${y - 4}z" fill="${esc(id.hairColor)}"/>`
    + eyes + brows + `<path d="${f.mouth}" transform="translate(${x + turn * 4} ${y})" stroke="#5a1f1f" stroke-width="2" fill="${e === 'shocked' ? '#5a1f1f' : 'none'}"/>`;
}

export function referenceSheet(name: string, code: string, id: CharacterIdentity, costume?: Costume): string {
  const W = 720;
  const H = 420;
  const c1 = costume?.primaryColor ?? '#567';
  const c2 = costume?.secondaryColor ?? '#ccc';
  const scaleH = Math.max(0.85, Math.min(1.15, (id.heightCm || 165) / 168));
  let turn = '';
  ([0, 1, 2] as const).forEach((t, i) => {
    const x = 90 + i * 120;
    const top = 250 - 120 * scaleH;
    turn += `<g>${head(x, top, id, 'neutral', t)}<rect x="${x - 28}" y="${top + 24}" width="56" height="${100 * scaleH}" rx="16" fill="${esc(c1)}"/>`
      + `<rect x="${x - 24}" y="${top + 24 + 100 * scaleH}" width="48" height="${70 * scaleH}" rx="8" fill="${esc(c2)}"/>`
      + `<text x="${x}" y="395" font-size="11" text-anchor="middle">${['front', '3/4', 'profile'][i]}</text></g>`;
  });
  let expr = '';
  (['neutral', 'happy', 'sad', 'angry', 'shocked', 'afraid'] as Emotion[]).forEach((e, i) => {
    const x = 440 + (i % 3) * 90;
    const y = 80 + Math.floor(i / 3) * 110;
    expr += `<g>${head(x, y, id, e, 0)}<text x="${x}" y="${y + 42}" font-size="11" text-anchor="middle">${e}</text></g>`;
  });
  const details = [
    `${id.ageAppearance} · ${id.gender} · ${id.heightCm} cm · ${id.body}`,
    `Hair: ${id.hairstyle}`,
    `Costume: ${costume ? `${costume.top}, ${costume.bottom}` : id.defaultCostume}`,
    `Voice: ${id.voice?.engine}/${id.voice?.voice} (${id.voice?.timbre})`,
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="sans-serif" role="img" aria-label="${esc(`Reference sheet for ${name}`)}">`
    + `<rect width="${W}" height="${H}" fill="#f7f5f0"/><text x="16" y="26" font-size="18" font-weight="bold">${esc(id.displayName || name)} <tspan font-size="12" fill="#666">${esc(code)}</tspan></text>`
    + `<line x1="30" y1="${250 + 50 * scaleH + 120}" x2="350" y2="${250 + 50 * scaleH + 120}" stroke="#bbb"/>`
    + turn + expr
    + details.map((d, i) => `<text x="400" y="${330 + i * 18}" font-size="12">${esc(d)}</text>`).join('')
    + `<rect x="400" y="${330 + details.length * 18 - 6}" width="24" height="12" fill="${esc(id.skinTone)}"/><rect x="428" y="${330 + details.length * 18 - 6}" width="24" height="12" fill="${esc(id.hairColor)}"/><rect x="456" y="${330 + details.length * 18 - 6}" width="24" height="12" fill="${esc(c1)}"/><rect x="484" y="${330 + details.length * 18 - 6}" width="24" height="12" fill="${esc(c2)}"/>`
    + `</svg>`;
}
