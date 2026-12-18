/**
 * AI Film Director: coordinates every department through the shared production data model.
 *
 * planProduction() is pure: given the parsed screenplay, cast identities, location designs and
 * any LOCKED department plans, it runs the departments in dependency order and returns a full
 * pre-production pack per scene. Locked plans are returned untouched (the director never
 * overwrites a locked decision); approved-but-unlocked plans are only replaced when the caller
 * asks to regenerate. The DB layer (repo.ts) persists the result as proposals for user approval.
 */
import { trackContinuity, type ContinuityIssue } from './continuity.ts';
import { breakdown, costumePlan, design, editPlan, shotList, soundPlan, storyboard } from './departments.ts';
import { planPerformance } from './performance.ts';
import type { CharacterIdentity, Costume, Department, Emotion, LocationDesign, ParsedScreenplay, ScenePackage } from './types.ts';

export const SCENE_STATES = ['draft', 'validated', 'preproduced', 'storyboard_approved', 'queued', 'rendering', 'rendered', 'qc_done', 'approved', 'locked', 'failed'] as const;
export type SceneState = (typeof SCENE_STATES)[number];

/** Allowed transitions of the per-scene production state machine. */
const NEXT: Record<SceneState, SceneState[]> = {
  draft: ['validated'],
  validated: ['preproduced', 'draft'],
  preproduced: ['storyboard_approved', 'preproduced', 'draft'],
  storyboard_approved: ['queued', 'preproduced'],
  queued: ['rendering', 'failed', 'storyboard_approved'],
  rendering: ['rendered', 'failed', 'queued'],
  rendered: ['qc_done', 'queued'],
  qc_done: ['approved', 'queued', 'preproduced'],
  approved: ['locked', 'queued', 'preproduced'],
  locked: ['approved'],
  failed: ['queued', 'preproduced'],
};

export function canTransition(from: SceneState, to: SceneState): boolean {
  return NEXT[from]?.includes(to) ?? false;
}

export interface CastMember { identity: CharacterIdentity; costumes: Costume[]; locked: boolean }

export interface ProductionInput {
  screenplay: ParsedScreenplay;
  cast: Record<string, CastMember>;
  locations: Record<string, LocationDesign>;
  era: string;
  lockedPlans?: Record<number, Partial<ScenePackage>>; // scene number -> locked department outputs
  carryIn?: Record<string, Emotion>; // from the previous episode
  onlyScenes?: number[];
}

export interface ProductionPlan {
  scenes: Record<number, ScenePackage>;
  continuityIssues: ContinuityIssue[];
  emotionCarry: Record<string, Emotion>;
  departmentsRun: { scene: number; department: Department; kept: boolean }[];
}

export function planProduction(input: ProductionInput): ProductionPlan {
  const sp = input.screenplay;
  const defaults: Record<string, string> = {};
  const lockedCostumes: Record<string, string> = {};
  const initialStatuses: Record<string, string> = {};
  for (const [name, m] of Object.entries(input.cast)) {
    defaults[name] = m.identity.defaultCostume || m.costumes[0]?.name || 'Main costume';
    if (m.locked) lockedCostumes[name] = defaults[name];
    if (m.identity.storyStatus && m.identity.storyStatus !== 'alive') initialStatuses[name] = m.identity.storyStatus;
  }
  const standing: Record<string, string[]> = {};
  for (const [loc, d] of Object.entries(input.locations)) standing[loc] = d.standingProps;
  const cont = trackContinuity({ scenes: sp.scenes, defaultCostumes: defaults, standingProps: standing, lockedCostumes, initialStatuses });

  const scenes: Record<number, ScenePackage> = {};
  const ran: ProductionPlan['departmentsRun'] = [];
  let carry: Record<string, Emotion> = { ...(input.carryIn ?? {}) };

  sp.scenes.forEach((scene, i) => {
    const c = cont.scenes[i];
    const locked = input.lockedPlans?.[scene.number] ?? {};
    const identities: Record<string, CharacterIdentity> = {};
    for (const n of scene.characters) if (input.cast[n]) identities[n] = input.cast[n].identity;

    const performance = locked.performance ?? planPerformance({ scene, identities, carryIn: carry });
    carry = { ...carry, ...performance.emotionCarry };
    if (input.onlyScenes && !input.onlyScenes.includes(scene.number)) return;

    const ids: Record<string, { identity: CharacterIdentity; costume?: Costume }> = {};
    for (const n of scene.characters) {
      const m = input.cast[n];
      if (!m) continue;
      const cname = c.costumes[n]?.costume;
      ids[n] = { identity: m.identity, costume: m.costumes.find((x) => x.name === cname) ?? m.costumes[0] };
    }
    const designPlan = locked.design ?? design(scene, c, input.era, input.locations[scene.location]);
    const camera = locked.camera ?? { shots: shotList(scene, performance, c) };
    const pkg: ScenePackage = {
      breakdown: locked.breakdown ?? breakdown(scene, c, performance),
      design: designPlan,
      costume: locked.costume ?? costumePlan(c),
      performance,
      camera,
      sound: locked.sound ?? soundPlan(scene, performance, c, { act: scene.act }),
      storyboard: locked.storyboard ?? { panels: storyboard(camera.shots, ids, designPlan) },
      edit: locked.edit ?? editPlan(scene, camera.shots, performance, { prevScene: sp.scenes[i - 1], nextScene: sp.scenes[i + 1], actEnd: sp.scenes[i + 1] ? sp.scenes[i + 1].act !== scene.act : true }),
    };
    for (const d of Object.keys(pkg) as Department[]) ran.push({ scene: scene.number, department: d, kept: Boolean(locked[d]) });
    scenes[scene.number] = pkg;
  });
  return { scenes, continuityIssues: cont.issues, emotionCarry: carry, departmentsRun: ran };
}
