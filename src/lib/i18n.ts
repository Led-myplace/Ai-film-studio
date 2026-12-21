/**
 * Interface language (independent of each film's language). English and Hindi are bundled;
 * keys missing in a language fall back to English. Add a language by adding a dictionary.
 */
import { useApp } from './app-context';

const en = {
  'nav.newFilm': 'New film', 'nav.myFilms': 'My films', 'nav.recent': 'Recent',
  'nav.projects': 'Projects', 'nav.notifications': 'Notifications', 'nav.community': 'Community', 'nav.legal': 'Consents & legal',
  'nav.admin': 'Administration', 'nav.settings': 'Settings', 'nav.group.studio': 'Studio', 'nav.group.share': 'Share', 'nav.group.system': 'System',
  'app.tagline': 'AI film production', 'common.save': 'Save', 'common.cancel': 'Cancel', 'common.approve': 'Approve', 'common.reject': 'Reject',
  'common.lock': 'Lock', 'common.unlock': 'Unlock', 'common.regenerate': 'Regenerate', 'common.edit': 'Edit', 'common.restore': 'Restore',
  'common.versions': 'Versions', 'common.comments': 'Comments', 'common.loading': 'Loading…', 'common.create': 'Create', 'common.delete': 'Delete',
  'projects.title': 'Projects', 'projects.new': 'New project', 'projects.empty': 'No projects yet', 'projects.emptyHint': 'Create a film or series. You write or generate the screenplay, the AI departments plan every scene, and you approve each step.',
  'project.overview': 'Overview', 'project.screenplay': 'Screenplay', 'project.cast': 'Cast', 'project.locations': 'Locations', 'project.scenes': 'Scenes',
  'project.continuity': 'Continuity', 'project.jobs': 'Production queue', 'project.export': 'Export', 'project.team': 'Team', 'project.activity': 'Activity', 'project.settings': 'Project settings',
  'project.pause': 'Pause production', 'project.resume': 'Resume production', 'project.paused': 'Production is paused',
  'scene.storyboard': 'Storyboard', 'scene.shots': 'Camera', 'scene.performance': 'Performance', 'scene.sound': 'Sound', 'scene.design': 'Design & costume',
  'scene.edit': 'Edit', 'scene.render': 'Render & QC', 'scene.breakdown': 'Breakdown',
  'settings.language': 'Interface language', 'settings.accessibility': 'Accessibility',
};
type Key = keyof typeof en;

const hi: Partial<Record<Key, string>> = {
  'nav.newFilm': 'नई फ़िल्म', 'nav.myFilms': 'मेरी फ़िल्में', 'nav.recent': 'हाल की',
  'nav.projects': 'प्रोजेक्ट', 'nav.notifications': 'सूचनाएँ', 'nav.community': 'समुदाय', 'nav.legal': 'सहमति और कानूनी',
  'nav.admin': 'प्रशासन', 'nav.settings': 'सेटिंग्स', 'nav.group.studio': 'स्टूडियो', 'nav.group.share': 'साझा करें', 'nav.group.system': 'सिस्टम',
  'app.tagline': 'एआई फ़िल्म निर्माण', 'common.save': 'सहेजें', 'common.cancel': 'रद्द करें', 'common.approve': 'स्वीकृत करें', 'common.reject': 'अस्वीकार करें',
  'common.lock': 'लॉक करें', 'common.unlock': 'अनलॉक करें', 'common.regenerate': 'फिर से बनाएँ', 'common.edit': 'संपादित करें', 'common.restore': 'पुनर्स्थापित करें',
  'common.versions': 'संस्करण', 'common.comments': 'टिप्पणियाँ', 'common.loading': 'लोड हो रहा है…', 'common.create': 'बनाएँ', 'common.delete': 'हटाएँ',
  'projects.title': 'प्रोजेक्ट', 'projects.new': 'नया प्रोजेक्ट', 'projects.empty': 'अभी कोई प्रोजेक्ट नहीं', 'projects.emptyHint': 'एक फ़िल्म या सीरीज़ बनाइए। आप पटकथा लिखें या बनवाएँ, एआई विभाग हर दृश्य की योजना बनाते हैं, और हर चरण को आप स्वीकृत करते हैं।',
  'project.overview': 'सारांश', 'project.screenplay': 'पटकथा', 'project.cast': 'कलाकार', 'project.locations': 'लोकेशन', 'project.scenes': 'दृश्य',
  'project.continuity': 'निरंतरता', 'project.jobs': 'निर्माण कतार', 'project.export': 'एक्सपोर्ट', 'project.team': 'टीम', 'project.activity': 'गतिविधि', 'project.settings': 'प्रोजेक्ट सेटिंग्स',
  'project.pause': 'निर्माण रोकें', 'project.resume': 'निर्माण फिर शुरू करें', 'project.paused': 'निर्माण रुका हुआ है',
  'scene.storyboard': 'स्टोरीबोर्ड', 'scene.shots': 'कैमरा', 'scene.performance': 'अभिनय', 'scene.sound': 'ध्वनि', 'scene.design': 'डिज़ाइन और पोशाक',
  'scene.edit': 'संपादन', 'scene.render': 'रेंडर और गुणवत्ता जाँच', 'scene.breakdown': 'विवरण',
  'settings.language': 'इंटरफ़ेस भाषा', 'settings.accessibility': 'सुलभता',
};

const DICTS: Record<string, Partial<Record<Key, string>>> = { en, hi };
export const UI_LANGUAGES = [{ id: 'en', label: 'English' }, { id: 'hi', label: 'हिन्दी (Hindi)' }] as const;

export function translate(lang: string, key: Key): string {
  return DICTS[lang]?.[key] ?? en[key] ?? key;
}

export function useT() {
  const { settings } = useApp();
  const lang = settings?.uiLanguage ?? 'en';
  return (key: Key) => translate(lang, key);
}
