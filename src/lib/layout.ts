/** Dashboard / navigation customization model. Stored per user in D1 (user_settings.layout). */

export type SectionType =
  | 'quick_actions'
  | 'assistant'
  | 'stats'
  | 'tasks_today'
  | 'upcoming_content'
  | 'recent_drafts'
  | 'custom_modules'
  | 'shortcuts'
  | 'notes'
  | 'memory'
  | 'profile';

export interface QuickAction {
  id: string;
  label: string;
  description: string;
  icon: string;
  color: string;
  path: string;
  prompt?: string;
}

export interface Section {
  id: string;
  type: SectionType;
  title: string;
  description: string;
  icon: string;
  color: string;
  hidden: boolean;
  size: 'half' | 'full';
  /** free text for the "notes" section */
  text?: string;
}

export interface NavItem {
  id: string;
  label: string;
  icon: string;
  path: string;
  hidden: boolean;
  group: string;
}

export interface Shortcut {
  id: string;
  label: string;
  url: string;
  icon: string;
  color: string;
}

export interface Layout {
  version: 1;
  welcome: {
    title: string;
    tagline: string;
    useTimeGreeting: boolean;
    greeting: string;
    subtitle: string;
    placeholder: string;
  };
  quickActions: QuickAction[];
  sections: Section[];
  nav: NavItem[];
  shortcuts: Shortcut[];
  columns: 1 | 2 | 3;
  suggestedPrompts: string[];
}

export const SECTION_CATALOG: { type: SectionType; title: string; description: string; icon: string }[] = [
  { type: 'assistant', title: 'AI Assistant', description: 'Ask anything or give a task', icon: 'Sparkles' },
  { type: 'quick_actions', title: 'Quick Actions', description: 'One-click shortcuts to your tools', icon: 'Zap' },
  { type: 'stats', title: 'Workspace Overview', description: 'Counts of tasks, drafts, documents and more', icon: 'Gauge' },
  { type: 'tasks_today', title: "Today's Tasks", description: 'Open tasks due today or overdue', icon: 'ListTodo' },
  { type: 'upcoming_content', title: 'Upcoming Content', description: 'Next items on your content calendar', icon: 'CalendarDays' },
  { type: 'recent_drafts', title: 'Recent Drafts', description: 'Latest saved drafts', icon: 'FileText' },
  { type: 'custom_modules', title: 'My AI Assistants', description: 'Custom AI modules you created', icon: 'Bot' },
  { type: 'shortcuts', title: 'Shortcuts', description: 'Custom links to pages or websites', icon: 'Link2' },
  { type: 'notes', title: 'Notes', description: 'A free-text sticky note', icon: 'Notebook' },
  { type: 'memory', title: 'Recent Memories', description: 'What your AI remembers', icon: 'Brain' },
  { type: 'profile', title: 'My Profile', description: 'Your profile card', icon: 'Users' },
];

export const DEFAULT_LAYOUT: Layout = {
  version: 1,
  welcome: {
    title: 'MY AI WORKSPACE',
    tagline: 'Your Personal AI-Powered Productivity & Marketing Hub.',
    useTimeGreeting: true,
    greeting: 'Good morning! What would you like to work on today?',
    subtitle: 'Your personal AI assistant for productivity, creativity, research, and digital marketing.',
    placeholder: 'Ask me anything or give me a task...',
  },
  quickActions: [
    { id: 'qa_plan', label: 'Plan My Day', description: 'AI time-blocked plan from your tasks', icon: 'AlarmClock', color: '#3b82f6', path: '/tasks?plan=1' },
    { id: 'qa_social', label: 'Create Social Post', description: 'Posts, captions, hooks & hashtags', icon: 'Megaphone', color: '#8b5cf6', path: '/marketing/social' },
    { id: 'qa_seo', label: 'Analyze SEO', description: 'Keywords, on-page checks & outlines', icon: 'TrendingUp', color: '#10b981', path: '/marketing/seo' },
    { id: 'qa_email', label: 'Write Email', description: 'Draft, rewrite and improve emails', icon: 'Mail', color: '#f59e0b', path: '/email' },
    { id: 'qa_research', label: 'Research a Topic', description: 'Live sources with citations', icon: 'Telescope', color: '#06b6d4', path: '/research' },
    { id: 'qa_doc', label: 'Summarize a Document', description: 'PDF, DOCX & TXT analysis', icon: 'FileSearch', color: '#f43f5e', path: '/documents' },
  ],
  sections: [
    { id: 'sec_assistant', type: 'assistant', title: 'AI Assistant', description: '', icon: 'Sparkles', color: '#3b82f6', hidden: false, size: 'full' },
    { id: 'sec_quick', type: 'quick_actions', title: 'Quick Actions', description: 'Jump straight into your most-used tools', icon: 'Zap', color: '#8b5cf6', hidden: false, size: 'full' },
    { id: 'sec_stats', type: 'stats', title: 'Workspace Overview', description: '', icon: 'Gauge', color: '#06b6d4', hidden: false, size: 'full' },
    { id: 'sec_tasks', type: 'tasks_today', title: "Today's Tasks", description: 'Due today or overdue', icon: 'ListTodo', color: '#3b82f6', hidden: false, size: 'half' },
    { id: 'sec_content', type: 'upcoming_content', title: 'Upcoming Content', description: 'From your content calendar', icon: 'CalendarDays', color: '#8b5cf6', hidden: false, size: 'half' },
    { id: 'sec_modules', type: 'custom_modules', title: 'My AI Assistants', description: 'Your custom AI modules', icon: 'Bot', color: '#10b981', hidden: false, size: 'half' },
    { id: 'sec_drafts', type: 'recent_drafts', title: 'Recent Drafts', description: '', icon: 'FileText', color: '#f59e0b', hidden: false, size: 'half' },
  ],
  nav: [
    { id: 'nav_dash', label: 'Dashboard', icon: 'LayoutDashboard', path: '/', hidden: false, group: 'Workspace' },
    { id: 'nav_chat', label: 'AI Assistant', icon: 'Sparkles', path: '/assistant', hidden: false, group: 'Workspace' },
    { id: 'nav_tasks', label: 'My Tasks', icon: 'ListTodo', path: '/tasks', hidden: false, group: 'Personal' },
    { id: 'nav_email', label: 'Email Assistant', icon: 'Mail', path: '/email', hidden: false, group: 'Personal' },
    { id: 'nav_docs', label: 'My Documents', icon: 'FileText', path: '/documents', hidden: false, group: 'Personal' },
    { id: 'nav_memory', label: 'AI Memory', icon: 'Brain', path: '/memory', hidden: false, group: 'Personal' },
    { id: 'nav_research', label: 'Research', icon: 'Telescope', path: '/research', hidden: false, group: 'Personal' },
    { id: 'nav_social', label: 'Content Studio', icon: 'Megaphone', path: '/marketing/social', hidden: false, group: 'Marketing' },
    { id: 'nav_calendar', label: 'Content Calendar', icon: 'CalendarDays', path: '/marketing/calendar', hidden: false, group: 'Marketing' },
    { id: 'nav_seo', label: 'SEO Assistant', icon: 'TrendingUp', path: '/marketing/seo', hidden: false, group: 'Marketing' },
    { id: 'nav_ads', label: 'Ads Assistant', icon: 'Target', path: '/marketing/ads', hidden: false, group: 'Marketing' },
    { id: 'nav_analytics', label: 'Analytics', icon: 'BarChart3', path: '/marketing/analytics', hidden: false, group: 'Marketing' },
    { id: 'nav_modules', label: 'My AI Assistants', icon: 'Bot', path: '/modules', hidden: false, group: 'AI Studio' },
    { id: 'nav_prompts', label: 'Prompt Studio', icon: 'FlaskConical', path: '/prompt-studio', hidden: false, group: 'AI Studio' },
    { id: 'nav_drafts', label: 'Saved Drafts', icon: 'Folder', path: '/drafts', hidden: false, group: 'AI Studio' },
    { id: 'nav_customize', label: 'Customize', icon: 'Palette', path: '/customize', hidden: false, group: 'System' },
    { id: 'nav_settings', label: 'Settings', icon: 'Settings', path: '/settings', hidden: false, group: 'System' },
  ],
  shortcuts: [],
  columns: 2,
  suggestedPrompts: [
    'Plan my week around 3 marketing priorities',
    'Give me 5 LinkedIn post ideas about AI in marketing',
    'Explain search intent types with examples',
    'Draft a polite follow-up email to a client',
  ],
};

/** Merge a stored layout with defaults so new app features appear without losing customizations. */
export function normalizeLayout(raw: unknown): Layout {
  const d = structuredClone(DEFAULT_LAYOUT);
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<Layout>;
  const out: Layout = {
    ...d,
    welcome: { ...d.welcome, ...(r.welcome ?? {}) },
    quickActions: Array.isArray(r.quickActions) ? r.quickActions : d.quickActions,
    sections: Array.isArray(r.sections) ? r.sections : d.sections,
    shortcuts: Array.isArray(r.shortcuts) ? r.shortcuts : d.shortcuts,
    columns: r.columns === 1 || r.columns === 2 || r.columns === 3 ? r.columns : d.columns,
    suggestedPrompts: Array.isArray(r.suggestedPrompts) ? r.suggestedPrompts : d.suggestedPrompts,
    nav: d.nav,
  };
  if (Array.isArray(r.nav)) {
    // Keep user order/labels; append any built-in nav items added in newer versions; never allow Settings/Customize to be lost.
    const stored = r.nav.filter((n) => n && typeof n.path === 'string');
    const missing = d.nav.filter((n) => !stored.some((s) => s.id === n.id));
    out.nav = [...stored, ...missing].map((n) => (n.path === '/settings' || n.path === '/customize' ? { ...n, hidden: false } : n));
  }
  return out;
}
