/**
 * Shared production data model.
 *
 * Every AI department reads and writes these shapes. They are stored as JSON in D1
 * (scenes.data, characters.identity, scene_plans.data ...) and are the single contract
 * between the writer, casting, acting, camera, design, costume, sound, editor, render
 * workers and quality control. Pure types: no runtime imports, safe for Node and Workers.
 */

export type Severity = 'critical' | 'major' | 'minor' | 'info';
export type Source = 'rules' | 'ai' | 'user';

export const EMOTIONS = [
  'neutral', 'happy', 'joyful', 'sad', 'grief', 'angry', 'furious', 'afraid', 'terrified', 'surprised',
  'shocked', 'disgusted', 'nervous', 'calm', 'tender', 'determined', 'confused', 'amused', 'ashamed', 'hopeful',
] as const;
export type Emotion = (typeof EMOTIONS)[number];

// ---------- Screenplay (parsed) ----------

export type BeatKind = 'action' | 'dialogue' | 'transition' | 'pause' | 'note';

export interface Beat {
  idx: number;
  kind: BeatKind;
  text: string;
  character?: string; // upper-case cue name for dialogue
  parenthetical?: string;
  extension?: string; // V.O., O.S., CONT'D
  dual?: boolean;
  emotion?: Emotion; // derived from parenthetical / text cues
  intensity?: number; // 0..1
  /** Characters named in an action line (upper-case names known to the screenplay). */
  mentions?: string[];
  /** Structured annotations attached to this beat ([[PROP: ...]], [[STATUS: ...]] ...). */
  annotations?: Annotation[];
}

export type Annotation =
  | { type: 'prop'; prop: string; change: 'enters' | 'exits' | 'held' | 'dropped' | 'broken' | 'given'; holder?: string }
  | { type: 'status'; character: string; status: string }
  | { type: 'costume'; character: string; costume: string }
  | { type: 'foreshadow'; key: string }
  | { type: 'payoff'; key: string }
  | { type: 'twist'; text: string }
  | { type: 'cliffhanger' }
  | { type: 'flashback' }
  | { type: 'arc'; character: string; stage: string }
  | { type: 'storyline'; name: string }
  | { type: 'weather'; value: string }
  | { type: 'note'; text: string };

export interface ParsedScene {
  number: number;
  heading: string;
  interior: 'INT' | 'EXT' | 'INT/EXT';
  location: string;
  timeOfDay: string; // DAY | NIGHT | MORNING | EVENING | CONTINUOUS | LATER | ...
  act?: number;
  sequence?: string; // section heading under the act
  flashback: boolean;
  storylines: string[];
  synopsis?: string;
  beats: Beat[];
  characters: string[]; // speaking + mentioned
  speakers: string[];
  weather?: string;
}

export interface CharacterIntro {
  name: string;
  description: string; // e.g. "(30s, sharp-eyed journalist)"
  firstScene: number;
}

export interface ParsedScreenplay {
  title?: string;
  meta: Record<string, string>;
  scenes: ParsedScene[];
  characters: string[];
  intros: CharacterIntro[];
  acts: number[];
  wordCount: number;
}

// ---------- Story intelligence ----------

export interface StoryIssue {
  severity: Severity;
  kind: string;
  message: string;
  scene?: number;
  source: Source;
}

export interface StoryReport {
  ok: boolean; // false when any critical issue exists
  issues: StoryIssue[];
  structure: {
    acts: { act: number; scenes: number; share: number }[];
    threeAct: boolean;
    storylines: string[];
    flashbacks: number;
    twists: number;
    foreshadowing: { key: string; setup?: number; payoff?: number }[];
    cliffhanger: boolean;
  };
  arcs: { character: string; stages: { scene: number; stage: string }[]; emotionPath: { scene: number; emotion: Emotion }[] }[];
  emotionalCurve: { scene: number; intensity: number; dominant: Emotion }[];
}

// ---------- Characters ----------

export interface VoiceProfile {
  engine: string; // tts engine id from the model register (e.g. kokoro, piper, espeak)
  voice: string; // engine-specific voice name
  language: string;
  pitch: number; // -1..1 relative
  rate: number; // 0.7..1.4
  timbre: string; // warm, bright, husky ...
  cloned?: boolean; // only with a voice_clone consent record
  consentId?: string;
}

export interface ActingStyle {
  expressiveness: number; // 0..1 how big facial reactions are
  gestureRate: number; // gestures per line
  stillness: number; // 0..1 tendency to hold still when listening
  blinkRate: number; // blinks per minute baseline
  signatureGestures: string[];
  nervousTics: string[];
  speechPace: number; // words per minute baseline
}

export interface CharacterIdentity {
  displayName: string;
  roleType: 'lead' | 'supporting' | 'minor' | 'background';
  gender: 'female' | 'male' | 'nonbinary' | 'unspecified';
  ageAppearance: string; // "30s"
  heightCm: number;
  body: string;
  skinTone: string; // hex for animatic + description
  skinDescription: string;
  hairColor: string; // hex
  hairstyle: string;
  faceReference: string; // asset key of an approved face reference, or ''
  faceDescription: string;
  visualTraits: string[];
  accessories: string[];
  personality: string[];
  emotionalTraits: string[];
  history: string;
  storyStatus: string; // alive, injured, dead, missing ...
  relationships: { with: string; kind: string; description?: string }[];
  voice: VoiceProfile;
  acting: ActingStyle;
  defaultCostume: string; // costume name
  variations: string[]; // approved appearance variations
}

export interface Costume {
  name: string;
  top: string;
  bottom: string;
  footwear: string;
  primaryColor: string; // hex
  secondaryColor: string; // hex
  accessories: string[];
  era: string;
  notes: string;
}

// ---------- Locations, props, environment ----------

export interface LocationDesign {
  kind: 'room' | 'building' | 'exterior' | 'vehicle' | 'other';
  interior: boolean;
  description: string;
  palette: string[]; // hex colours
  setDressing: string[];
  standingProps: string[]; // props always present unless the script moves them
}

export interface PropState {
  prop: string;
  present: boolean;
  holder?: string; // character name when held
  condition: string; // intact, broken ...
}

export interface EnvironmentState {
  location: string;
  timeOfDay: string;
  weather: string;
  lighting: string;
  storyDay: number;
  props: PropState[];
}

// ---------- Pre-production pack (one entry per department per scene) ----------

export interface Breakdown {
  scene: number;
  heading: string;
  summary: string;
  pageEighths: number;
  estDurationMs: number;
  characters: string[];
  backgroundCharacters: string[];
  location: string;
  timeOfDay: string;
  weather: string;
  props: string[];
  costumes: { character: string; costume: string; change: boolean }[];
  sfx: string[];
  requirements: string[];
}

export type ShotSize = 'EWS' | 'WS' | 'MS' | 'MCU' | 'CU' | 'ECU' | 'OTS' | 'TWO' | 'INSERT';
export type CameraMove = 'static' | 'pan' | 'tilt' | 'dolly_in' | 'dolly_out' | 'track' | 'handheld' | 'crane' | 'push_in';

export interface Shot {
  idx: number;
  beatFrom: number;
  beatTo: number;
  size: ShotSize;
  angle: 'eye' | 'low' | 'high' | 'overhead' | 'dutch';
  move: CameraMove;
  lensMm: number;
  depthOfField: 'deep' | 'medium' | 'shallow';
  subject: string[]; // characters in frame
  focus?: string;
  side: 'left' | 'right' | 'center'; // screen side for 180-degree rule
  composition: string;
  lighting: { key: string; mood: string; colorTemp: number; contrast: 'low' | 'medium' | 'high' };
  durationMs: number;
  purpose: string;
}

export interface CharacterPerformance {
  character: string;
  role: 'speaker' | 'listener' | 'background';
  emotion: Emotion;
  intensity: number;
  expression: { brows: string; eyes: string; mouth: string };
  gazeTarget: string; // character name, 'camera', 'down', 'away', 'object:<prop>'
  blinkPerMin: number;
  head: string;
  shoulders: string;
  hands: string;
  body: string; // sitting, standing, walking ...
  breathing: 'slow' | 'normal' | 'fast' | 'held' | 'sobbing';
  special?: 'crying' | 'laughing' | 'shock' | 'nervous' | 'sigh';
  vocal?: { pace: number; pitch: number; volume: number; style: string };
}

export interface PerformanceBeat {
  beat: number;
  startMs: number;
  endMs: number;
  pauseBeforeMs: number;
  line?: string;
  speaker?: string;
  addressee?: string;
  characters: CharacterPerformance[];
}

export interface PerformancePlan {
  scene: number;
  durationMs: number;
  beats: PerformanceBeat[];
  emotionCarry: Record<string, Emotion>; // emotional state at end of scene, used by next scene
}

export interface AudioCue {
  track: 'dialogue' | 'music' | 'sfx' | 'ambience' | 'foley';
  startMs: number;
  endMs: number;
  description: string;
  gen: string; // generator id the worker uses (pad, rain, wind, crowd, traffic, footsteps, door, impact ...)
  params: Record<string, number | string>;
  gainDb: number;
  syncBeat?: number;
  licence: string; // 'generated' | asset licence id
}

export interface SoundPlan {
  cues: AudioCue[];
  mix: { duckingDb: number; dialogueTargetLufs: number; masterLufs: number; truePeakDb: number };
}

export interface StoryboardPanel {
  shot: number;
  caption: string;
  description: string;
  svg: string; // procedural frame, always available without GPU
  imageKey?: string; // AI-generated frame when a GPU image model is enabled
}

export interface EditDecision {
  shot: number;
  inMs: number;
  outMs: number;
  transition: 'cut' | 'dissolve' | 'fade_in' | 'fade_out' | 'match_cut' | 'wipe';
  transitionMs: number;
  note: string;
}

export interface EditPlan {
  decisions: EditDecision[];
  durationMs: number;
  pacing: 'slow' | 'measured' | 'brisk' | 'frantic';
  alternates: { name: string; description: string; decisions: EditDecision[] }[];
}

export interface DesignPlan {
  location: string;
  design: LocationDesign;
  envIn: EnvironmentState;
  envOut: EnvironmentState;
}

export interface CostumePlan {
  assignments: { character: string; costume: string; change: boolean; reason: string }[];
}

export interface ScenePackage {
  breakdown: Breakdown;
  design: DesignPlan;
  costume: CostumePlan;
  performance: PerformancePlan;
  camera: { shots: Shot[] };
  sound: SoundPlan;
  storyboard: { panels: StoryboardPanel[] };
  edit: EditPlan;
}

export type Department = keyof ScenePackage;
export const DEPARTMENTS: Department[] = ['breakdown', 'design', 'costume', 'performance', 'camera', 'sound', 'storyboard', 'edit'];

// ---------- Quality control ----------

export const QC_CHECKS = [
  'character_identity', 'facial_expression', 'emotional_continuity', 'body_movement', 'dialogue_accuracy', 'lip_sync',
  'voice_consistency', 'background_consistency', 'costume_consistency', 'prop_continuity', 'visual_defects',
  'audio_defects', 'scene_transitions', 'story_continuity',
] as const;
export type QcCheckName = (typeof QC_CHECKS)[number];

export interface QcCheck {
  check: QcCheckName;
  status: 'pass' | 'fail' | 'not_run';
  severity: Severity; // severity of the worst finding (info when pass / not_run)
  message: string;
  method: string; // how the check was performed; for not_run, why it could not run
  findings: { severity: Severity; message: string; atMs?: number }[];
}

export interface QcReport {
  overall: 'pass' | 'fail' | 'incomplete';
  checks: QcCheck[];
  counts: Record<Severity, number>;
  regenerate: { check: QcCheckName; reason: string }[];
}

/** Measurements a render worker reports back about a finished render. All values are real measurements. */
export interface RenderMeasurements {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  videoStreams: number;
  audioStreams: number;
  subtitleStreams: number;
  blackSegments: { startMs: number; endMs: number }[];
  frozenSegments: { startMs: number; endMs: number }[];
  integratedLufs?: number;
  truePeakDb?: number;
  clippedSamples?: number;
  silenceSegments?: { startMs: number; endMs: number }[];
  dialogueLines: { beat: number; character: string; startMs: number; endMs: number; ttsEngine: string; voice: string; synthesized: boolean }[];
  transcript?: { beat: number; text: string }[]; // from ASR when an ASR model ran
  lipSync?: { method: string; score: number }; // only when a lip-sync evaluator ran
  identity?: { method: string; scores: Record<string, number> }; // only when a face model ran
  renderer: string; // animatic-cpu | storybook-ai-pictures | storybook-mock-pictures | video-gpu
  modelsUsed: { id: string; name: string; licence: string }[];
}
