/** Starting points shown on the new-film screen. Each one is just a prompt the person can edit. */
export interface FilmTemplate { id: string; title: string; hint: string; prompt: string }

export const TEMPLATES: FilmTemplate[] = [
  {
    id: 'kids-3d', title: '3D kids story', hint: '1–2 min, narrated',
    prompt: 'A 90-second 3D animated story for kids in English: a brave baby elephant gets lost in the jungle and is helped home by a kind little monkey. cute stylised cartoon animal characters, bright jungle colours, a warm storyteller narrating, a few short lines from the animals, and a happy ending with a simple lesson about friendship.',
  },
  {
    id: 'product-ad', title: 'Product advert', hint: '30–60 s, cinematic',
    prompt: 'Create a 45-second cinematic advertisement for a luxury perfume. A woman walks through Paris at night under golden street lights, with slow dramatic camera moves, emotional music and a calm female voiceover.',
  },
  {
    id: 'short-story', title: 'Short story', hint: '2–3 min drama',
    prompt: 'A 2-minute emotional short film about an old man who finds a letter from his late wife hidden in a book, set in a small Indian town in the monsoon.',
  },
  {
    id: 'reel', title: 'Vertical reel', hint: '9:16 for social',
    prompt: 'A 20-second vertical (9:16) reel for a new coffee shop: steam rising from a cup, quick cuts of the barista at work, upbeat music, and the text "Open now" at the end.',
  },
  {
    id: 'explainer', title: 'Explainer', hint: '60 s, clear voiceover',
    prompt: 'A 60-second explainer film showing how a family uses a home-building app to plan their new house, with a friendly male voiceover, bright daylight and simple, clean visuals.',
  },
  {
    id: 'trailer', title: 'Movie trailer', hint: 'Dramatic teaser',
    prompt: 'A 40-second thriller teaser: a journalist receives an anonymous phone call at midnight and follows the clues through a rainy city. Dark lighting, tense music, no dialogue until the final line.',
  },
];

export const EDIT_SUGGESTIONS = ['Make it more cinematic', 'Make the video vertical', 'Add two more scenes', 'Make the lighting darker', 'Make it more emotional', 'Change the background music'];

/** A short project title from the first words of a prompt. */
export function titleFromPrompt(prompt: string) {
  const clean = prompt.replace(/\s+/g, ' ').replace(/^(please\s+)?(create|make|generate|write|produce)\s+(me\s+)?(an?\s+)?/i, '').trim();
  const words = clean.split(' ').slice(0, 7).join(' ').replace(/[.,;:!?-]+$/, '');
  const t = words.charAt(0).toUpperCase() + words.slice(1);
  return (t || 'Untitled film').slice(0, 80);
}
